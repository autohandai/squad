// Where agent telemetry goes (ADR-0354): Settings → OpenTelemetry, or the
// standard OTEL_* variables, which win. Off until someone turns it on. Saved
// owner-only in <squadStateDir>/telemetry-export.json; header values are keys,
// so they are written there and never read back to the app.
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { writePersistentJson } from "../persistent-json.mjs";
import { SEVERITY } from "../otel-logs.mjs";
import { SIGNALS, exportersFor, exportersFromEnv, metricsPayload, postOtlp, tracesPayload, encodeSpan } from "./otlp.mjs";
import { randomBytes } from "node:crypto";

const FILE = "telemetry-export.json";
const MAX_HEADERS = 10;
const refuse = (message) => Object.assign(new Error(message), { status: 400 });

export function normalizeEndpoint(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  let url;
  try { url = new URL(text); } catch { throw refuse("Enter a full address, for example http://localhost:4318."); }
  if (!["http:", "https:"].includes(url.protocol)) throw refuse("The address must start with http:// or https://.");
  if (url.username || url.password) throw refuse("Put the user name or key in a header, not in the address.");
  if (url.search || url.hash) throw refuse("The address can't contain ? or #. Put keys in a header.");
  return url.href.replace(/\/+$/, "").replace(/\/v1\/(?:logs|traces|metrics)$/, "");
}

/** Values left out keep the saved one, but never follow to another server. */
export function normalizeHeaders(input, saved = {}, sameServer = true) {
  const rows = Array.isArray(input) ? input : [];
  if (rows.length > MAX_HEADERS) throw refuse(`Use at most ${MAX_HEADERS} headers.`);
  const headers = {}, kept = Object.fromEntries(Object.entries(saved).map(([name, value]) => [name.toLowerCase(), value]));
  for (const row of rows) {
    const name = String(row?.name || "").trim();
    if (!name && !row?.value) continue;
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/.test(name)) throw refuse(`“${name.slice(0, 40)}” isn't a valid header name.`);
    if (/^(?:host|content-length|content-type|connection|transfer-encoding)$/i.test(name)) throw refuse(`Squad sets the ${name} header itself.`);
    if (Object.keys(headers).some((other) => other.toLowerCase() === name.toLowerCase())) throw refuse(`${name} is listed twice.`);
    const typed = typeof row.value === "string" ? row.value.trim() : "";
    if (!typed && kept[name.toLowerCase()] !== undefined && !sameServer) throw refuse(`Enter the value of ${name} again, because the address changed.`);
    const value = typed || kept[name.toLowerCase()] || "";
    if (!value) throw refuse(`Enter a value for ${name}.`);
    if (value.length > 8000 || /[^\x20-\x7e]/.test(value)) throw refuse(`The value of ${name} contains characters a header can't carry.`);
    headers[name] = value;
  }
  return headers;
}

const origin = (endpoint) => { try { return new URL(endpoint).origin; } catch { return ""; } };

export function createTelemetrySettings({ stateDir, logger, agents, env = process.env }) {
  const path = join(stateDir, FILE);
  const fromEnv = exportersFromEnv(env);
  const managed = SIGNALS.some((signal) => fromEnv[signal].endpoint);
  const envContent = !/^(?:false|0|no_content)$/i.test(String(env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT || "").trim());
  let saved = { enabled: false, endpoint: "", headers: {}, includeContent: false }, problem = "";
  try {
    const stored = JSON.parse(readFileSync(path, "utf8"));
    saved = { enabled: stored.enabled === true, endpoint: normalizeEndpoint(stored.endpoint), headers: stored.headers && typeof stored.headers === "object" ? stored.headers : {}, includeContent: stored.includeContent === true };
  } catch (error) { if (error.code !== "ENOENT") problem = "The saved OpenTelemetry settings could not be read, so nothing is sent. Save them again."; }

  function apply() {
    const exporters = managed ? fromEnv : exportersFor(saved.enabled ? saved : {});
    logger.configure({ exporter: exporters.logs, includeContent: managed ? envContent : saved.includeContent });
    agents.configure(exporters);
  }
  apply();

  function view() {
    const queues = { logs: logger.queue, traces: agents.traces, metrics: agents.metrics };
    return {
      managed, problem,
      enabled: managed || saved.enabled,
      endpoint: managed ? (env.OTEL_EXPORTER_OTLP_ENDPOINT ? origin(env.OTEL_EXPORTER_OTLP_ENDPOINT) : SIGNALS.map((signal) => origin(fromEnv[signal].endpoint)).find(Boolean)) : saved.endpoint,
      headerNames: managed ? [] : Object.keys(saved.headers),
      includeContent: logger.includeContent,
      signals: Object.fromEntries(SIGNALS.map((signal) => { const queue = queues[signal]; return [signal, { enabled: queue.enabled, sent: queue.sent, dropped: queue.dropped, waiting: queue.pending.length, lastSentAt: queue.lastSentAt, lastError: queue.lastError }]; })),
    };
  }

  function merge(input = {}) {
    const endpoint = input.endpoint === undefined ? saved.endpoint : normalizeEndpoint(input.endpoint);
    const headers = input.headers === undefined && origin(endpoint) === origin(saved.endpoint) ? saved.headers
      : normalizeHeaders(input.headers ?? Object.keys(saved.headers).map((name) => ({ name })), saved.headers, origin(endpoint) === origin(saved.endpoint));
    return { enabled: typeof input.enabled === "boolean" ? input.enabled : saved.enabled, endpoint, headers, includeContent: typeof input.includeContent === "boolean" ? input.includeContent : saved.includeContent };
  }

  return {
    view,
    async save(input) {
      if (managed) throw Object.assign(new Error("OpenTelemetry is set by environment variables on this computer. Change it there."), { status: 409 });
      const next = merge(input);
      if (next.enabled && !next.endpoint) throw refuse("Enter the collector's address first.");
      await writePersistentJson(path, next);
      saved = next; problem = "";
      apply();
      return view();
    },
    /** Send one record of each kind, with what is typed or what is saved. */
    async test(input) {
      const target = managed ? fromEnv : exportersFor(merge(input));
      if (!SIGNALS.some((signal) => target[signal].endpoint)) throw refuse("Enter the collector's address first.");
      const at = Date.now(), traceId = randomBytes(16).toString("hex"), spanId = randomBytes(8).toString("hex");
      const context = agents.context, time = `${BigInt(at) * 1_000_000n}`;
      const payloads = {
        logs: logger.payload([{ scope: logger.scope, record: { timeUnixNano: time, observedTimeUnixNano: time, severityNumber: SEVERITY.INFO, severityText: "INFO", body: { stringValue: "Autohand Squad test" }, attributes: [{ key: "event.name", value: { stringValue: "autohand.squad.test" } }], traceId, spanId } }]),
        traces: tracesPayload(context, [encodeSpan({ traceId, spanId, name: "autohand.squad.test", startMs: at, endMs: at + 1 })]),
        metrics: metricsPayload(context, [{ name: "autohand.squad.test", unit: "1", gauge: { dataPoints: [{ timeUnixNano: time, asInt: "1" }] } }]),
      };
      const results = await Promise.all(SIGNALS.map(async (signal) => {
        if (!target[signal].endpoint) return [signal, { state: "off" }];
        try {
          const { rejected, message } = await postOtlp({ ...target[signal], timeoutMs: Math.min(target[signal].timeoutMs, 10_000) }, payloads[signal]);
          return [signal, rejected ? { state: "failed", error: message || "The collector refused the record." } : { state: "ok" }];
        } catch (error) { return [signal, { state: "failed", error: error.message }]; }
      }));
      return Object.fromEntries(results);
    },
  };
}
