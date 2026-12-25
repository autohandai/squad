// OpenTelemetry log records for the Squad bridge.
//
// Every log line the bridge writes is an OTLP/JSON `ResourceLogs` envelope
// holding one `LogRecord` (the OpenTelemetry Logs Data Model), one JSON object
// per line. That is exactly what the OpenTelemetry Collector's `otlpjsonfile`
// receiver consumes, so the files can be tailed into any backend without a
// custom parser. When OTEL_EXPORTER_OTLP_ENDPOINT (or the logs-specific
// variable) is set, the same records are batched and POSTed with OTLP/HTTP.
//
// Environment (standard OpenTelemetry names):
//   OTEL_SERVICE_NAME                    resource service.name (default autohand-squad-web)
//   OTEL_RESOURCE_ATTRIBUTES             key=value,key=value merged into the resource
//   OTEL_EXPORTER_OTLP_ENDPOINT          base URL; /v1/logs is appended
//   OTEL_EXPORTER_OTLP_LOGS_ENDPOINT     full logs URL (takes precedence)
//   OTEL_EXPORTER_OTLP_HEADERS           key=value,key=value request headers
//   OTEL_EXPORTER_OTLP_LOGS_HEADERS      logs-specific headers (merged, takes precedence)
//   OTEL_EXPORTER_OTLP_TIMEOUT           export timeout in ms (default 10000)
//   OTEL_LOG_LEVEL                       minimum severity to write/export (default INFO)

import { randomBytes } from "node:crypto";
import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { dirname } from "node:path";
import process from "node:process";
import { OtlpQueue, exportersFromEnv, parseKeyValueList } from "./telemetry/otlp.mjs";
import { withoutContent } from "./telemetry/privacy.mjs";

export const SEVERITY = Object.freeze({
  TRACE: 1,
  DEBUG: 5,
  INFO: 9,
  WARN: 13,
  ERROR: 17,
  FATAL: 21,
});

const SEVERITY_TEXT = new Map([
  [1, "TRACE"],
  [5, "DEBUG"],
  [9, "INFO"],
  [13, "WARN"],
  [17, "ERROR"],
  [21, "FATAL"],
]);

export function severityFromText(text, fallback = SEVERITY.INFO) {
  const upper = String(text || "").trim().toUpperCase();
  for (const [number, name] of SEVERITY_TEXT) {
    if (name === upper) return number;
  }
  if (upper === "WARNING") return SEVERITY.WARN;
  if (upper === "ERR") return SEVERITY.ERROR;
  return fallback;
}

export function severityText(number) {
  const known = SEVERITY_TEXT.get(number);
  if (known) return known;
  if (number >= 21) return "FATAL";
  if (number >= 17) return "ERROR";
  if (number >= 13) return "WARN";
  if (number >= 9) return "INFO";
  if (number >= 5) return "DEBUG";
  return "TRACE";
}

/** Encode a JS value as an OTLP AnyValue. */
export function anyValue(value) {
  if (value === null || value === undefined) return { stringValue: "" };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { boolValue: value };
  if (typeof value === "number") {
    return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value };
  }
  if (typeof value === "bigint") return { intValue: value.toString() };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(anyValue) } };
  if (typeof value === "object") {
    return { kvlistValue: { values: Object.entries(value).map(([key, item]) => ({ key, value: anyValue(item) })) } };
  }
  return { stringValue: String(value) };
}

/** Decode an OTLP AnyValue back into a JS value. */
export function fromAnyValue(value) {
  if (!value || typeof value !== "object") return value;
  if ("stringValue" in value) return value.stringValue;
  if ("boolValue" in value) return value.boolValue;
  if ("intValue" in value) {
    const parsed = Number(value.intValue);
    return Number.isSafeInteger(parsed) ? parsed : value.intValue;
  }
  if ("doubleValue" in value) return value.doubleValue;
  if ("arrayValue" in value) return (value.arrayValue?.values || []).map(fromAnyValue);
  if ("kvlistValue" in value) {
    return Object.fromEntries((value.kvlistValue?.values || []).map((entry) => [entry.key, fromAnyValue(entry.value)]));
  }
  return undefined;
}

export function attributesFromObject(attributes = {}) {
  return Object.entries(attributes)
    .filter(([, value]) => value !== undefined && value !== null && value !== "")
    .map(([key, value]) => ({ key, value: anyValue(value) }));
}

export function attributesToObject(attributes = []) {
  return Object.fromEntries((Array.isArray(attributes) ? attributes : []).map((entry) => [entry.key, fromAnyValue(entry.value)]));
}

function nowNano(date = Date.now()) {
  return `${BigInt(Math.floor(date)) * 1_000_000n + (process.hrtime.bigint() % 1_000_000n)}`;
}

/** Deterministic 32-hex trace id for a run or session id so records correlate. */
export function traceIdFor(seed) {
  const text = String(seed || "");
  if (!text) return randomBytes(16).toString("hex");
  const hex = text.replace(/[^0-9a-f]/gi, "").toLowerCase();
  // Only an id that is a UUID is used as it is. A longer id with a UUID inside
  // ("external-claude-<session>-2") would give every prompt of a session one trace.
  if (hex.length === 32 && /^[0-9a-f-]+$/i.test(text)) return hex;
  let hash = 0xcbf29ce484222325n;
  for (const char of text) {
    hash ^= BigInt(char.codePointAt(0));
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  const first = hash.toString(16).padStart(16, "0");
  let second = 0x84222325cbf29ce4n;
  for (const char of [...text].reverse()) {
    second ^= BigInt(char.codePointAt(0));
    second = (second * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return `${first}${second.toString(16).padStart(16, "0")}`.slice(0, 32);
}

export function spanIdFor(seed) {
  return traceIdFor(`span:${seed || randomBytes(8).toString("hex")}`).slice(0, 16);
}

/**
 * Build a single OTLP/JSON ResourceLogs envelope holding one LogRecord.
 * `body` may be a string or a structured object (encoded as kvlist).
 */
export function buildLogEnvelope({
  body,
  severityNumber = SEVERITY.INFO,
  attributes = {},
  resource,
  scope,
  timestamp = Date.now(),
  traceId = "",
  spanId = "",
} = {}) {
  const record = {
    timeUnixNano: nowNano(timestamp),
    observedTimeUnixNano: nowNano(Date.now()),
    severityNumber,
    severityText: severityText(severityNumber),
    body: anyValue(body),
    attributes: attributesFromObject(attributes),
    droppedAttributesCount: 0,
  };
  if (traceId) record.traceId = traceId;
  if (spanId) record.spanId = spanId;
  return {
    resourceLogs: [
      {
        resource: { attributes: attributesFromObject(resource || {}) },
        scopeLogs: [
          {
            scope: { name: scope?.name || "autohand.squad", version: scope?.version || "" },
            logRecords: [record],
          },
        ],
      },
    ],
  };
}

/** Flatten one OTLP/JSON line (or envelope) into readable records. */
export function parseLogEnvelope(input) {
  let envelope = input;
  if (typeof input === "string") {
    try {
      envelope = JSON.parse(input);
    } catch {
      return [];
    }
  }
  const output = [];
  for (const resourceLogs of envelope?.resourceLogs || []) {
    const resource = attributesToObject(resourceLogs?.resource?.attributes);
    for (const scopeLogs of resourceLogs?.scopeLogs || []) {
      for (const record of scopeLogs?.logRecords || []) {
        const nano = BigInt(record.timeUnixNano || record.observedTimeUnixNano || 0);
        output.push({
          timestamp: new Date(Number(nano / 1_000_000n)).toISOString(),
          severityNumber: Number(record.severityNumber) || SEVERITY.INFO,
          severityText: record.severityText || severityText(Number(record.severityNumber) || SEVERITY.INFO),
          body: fromAnyValue(record.body),
          attributes: attributesToObject(record.attributes),
          resource,
          scope: scopeLogs?.scope?.name || "",
          traceId: record.traceId || "",
          spanId: record.spanId || "",
        });
      }
    }
  }
  return output;
}

export function exporterConfigFromEnv(env = process.env) {
  return exportersFromEnv(env).logs;
}

export function resourceFromEnv({ serviceName, serviceVersion, instanceId, extra = {}, env = process.env } = {}) {
  return {
    "service.name": String(env.OTEL_SERVICE_NAME || serviceName || "autohand-squad-web"),
    "service.version": serviceVersion || "",
    "service.instance.id": instanceId || "",
    "host.name": extra["host.name"] || "",
    "os.type": process.platform,
    "process.pid": process.pid,
    ...extra,
    ...parseKeyValueList(env.OTEL_RESOURCE_ATTRIBUTES),
  };
}

/**
 * A logger that appends OTLP/JSON lines to a file and, when configured,
 * exports batches over OTLP/HTTP. File writes are serialized per path so
 * concurrent chunks never interleave; export never blocks the caller.
 * `includeContent` decides what is exported, never what the files keep.
 */
export class OtelLogger {
  constructor({ resource, scope, minimumSeverity, exporter, includeContent = true, flushIntervalMs = 2000, maxBatch = 200 } = {}) {
    this.resource = resource || resourceFromEnv();
    this.scope = scope || { name: "autohand.squad", version: this.resource["service.version"] || "" };
    this.minimumSeverity = minimumSeverity ?? severityFromText(process.env.OTEL_LOG_LEVEL, SEVERITY.INFO);
    this.includeContent = includeContent;
    this.queue = new OtlpQueue({ build: (items) => this.payload(items), exporter: exporter || exporterConfigFromEnv(), flushIntervalMs, maxBatch });
    this.writeChains = new Map();
    this.fileSizes = new Map();
  }

  get exporter() { return this.queue.exporter; }
  get exportEnabled() { return this.queue.enabled; }
  get exportFailures() { return this.queue.failures; }
  get lastExportError() { return this.queue.lastError; }

  /** Send somewhere else from now on. */
  configure({ exporter, includeContent }) {
    this.includeContent = includeContent;
    this.queue.configure(exporter);
  }

  payload(items) {
    const scopes = new Map();
    for (const { scope, record } of items) {
      const row = scopes.get(scope.name) || { scope, logRecords: [] };
      row.logRecords.push(record); scopes.set(scope.name, row);
    }
    return { resourceLogs: [{ resource: { attributes: attributesFromObject(this.resource) }, scopeLogs: [...scopes.values()] }] };
  }

  record({ file, body, severityNumber = SEVERITY.INFO, attributes = {}, timestamp, traceId, spanId, scope, maxFileBytes = 0 }) {
    if (severityNumber < this.minimumSeverity) return null;
    const envelope = buildLogEnvelope({
      body,
      severityNumber,
      attributes,
      resource: this.resource,
      scope: scope || this.scope,
      timestamp,
      traceId,
      spanId,
    });
    if (file) this.appendLine(file, `${JSON.stringify(envelope)}\n`, maxFileBytes);
    this.exportRecord(envelope.resourceLogs[0].scopeLogs[0].logRecords[0], scope);
    return envelope;
  }

  /** Export a record another part of Squad already stored (the activity trail). */
  exportRecord(record, scope = this.scope) {
    if (!this.exportEnabled || Number(record.severityNumber) < this.minimumSeverity) return;
    const { id: _id, ...sendable } = record;
    const kept = this.includeContent ? sendable : withoutContent(sendable);
    if (kept) this.queue.push({ scope, record: kept });
  }

  /** `maxFileBytes`: past it the file becomes `<file>.1`, replacing the last one. */
  appendLine(file, line, maxFileBytes = 0) {
    const previous = this.writeChains.get(file) || Promise.resolve();
    const next = previous
      .then(() => mkdir(dirname(file), { recursive: true }))
      .then(async () => {
        if (!maxFileBytes) return;
        const size = this.fileSizes.get(file) ?? await stat(file).then((info) => info.size, () => 0);
        const full = size > 0 && size + line.length > maxFileBytes;
        if (full) await rename(file, `${file}.1`);
        this.fileSizes.set(file, (full ? 0 : size) + Buffer.byteLength(line));
      })
      .then(() => appendFile(file, line, "utf8"))
      .catch(() => { this.fileSizes.delete(file); });
    this.writeChains.set(file, next);
    // A finished run's file is never written again; don't remember it forever.
    void next.then(() => { if (this.writeChains.get(file) === next) this.writeChains.delete(file); });
    return next;
  }

  flush() { return this.queue.flush(); }

  async close() {
    const writes = Promise.all(this.writeChains.values());
    await this.queue.close();
    await writes;
    await Promise.all(this.writeChains.values());
  }
}
