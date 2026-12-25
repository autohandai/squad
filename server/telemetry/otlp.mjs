// OTLP/HTTP export for all three signals (ADR-0354): where to send, the queue
// that sends, and the JSON shapes of spans and histograms. No SDK dependency.
import { anyValue, attributesFromObject } from "../otel-logs.mjs";

export const SIGNALS = Object.freeze(["logs", "traces", "metrics"]);
const PATHS = { logs: "/v1/logs", traces: "/v1/traces", metrics: "/v1/metrics" };
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_QUEUED = 5000;
// The statuses OTLP/HTTP says to retry; anything else is refused for good.
const RETRYABLE = new Set([429, 502, 503, 504]);
const MAX_BACKOFF_MS = 60_000;

export function parseKeyValueList(value) {
  const entries = {};
  for (const pair of String(value || "").split(",")) {
    const index = pair.indexOf("=");
    if (index <= 0) continue;
    const key = pair.slice(0, index).trim();
    const raw = pair.slice(index + 1).trim();
    if (!key) continue;
    try { entries[key] = decodeURIComponent(raw); } catch { entries[key] = raw; }
  }
  return entries;
}

export const signalUrl = (base, signal) => `${String(base).replace(/\/+$/, "")}${PATHS[signal]}`;

/** The standard variables, per signal. A signal with no endpoint is off. */
export function exportersFromEnv(env = process.env) {
  const text = (name) => String(env[name] || "").trim();
  const off = text("OTEL_SDK_DISABLED").toLowerCase() === "true";
  const base = text("OTEL_EXPORTER_OTLP_ENDPOINT");
  return Object.fromEntries(SIGNALS.map((signal) => {
    const upper = signal.toUpperCase();
    const own = text(`OTEL_EXPORTER_OTLP_${upper}_ENDPOINT`);
    const none = off || text(`OTEL_${upper}_EXPORTER`).toLowerCase() === "none";
    return [signal, {
      endpoint: none ? "" : own || (base ? signalUrl(base, signal) : ""),
      headers: { ...parseKeyValueList(env.OTEL_EXPORTER_OTLP_HEADERS), ...parseKeyValueList(env[`OTEL_EXPORTER_OTLP_${upper}_HEADERS`]) },
      timeoutMs: Number(text(`OTEL_EXPORTER_OTLP_${upper}_TIMEOUT`)) || Number(text("OTEL_EXPORTER_OTLP_TIMEOUT")) || DEFAULT_TIMEOUT_MS,
    }];
  }));
}

export function exportersFor({ endpoint = "", headers = {} } = {}) {
  return Object.fromEntries(SIGNALS.map((signal) => [signal, { endpoint: endpoint ? signalUrl(endpoint, signal) : "", headers, timeoutMs: DEFAULT_TIMEOUT_MS }]));
}

/** One POST. Throws an error carrying `retryable` and `retryAfterMs`. */
export async function postOtlp({ endpoint, headers = {}, timeoutMs = DEFAULT_TIMEOUT_MS }, payload) {
  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(payload),
      // Never carry the person's key to an address they did not enter.
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const reason = error?.name === "TimeoutError" ? `no answer within ${Math.round(timeoutMs / 1000)} seconds` : error?.cause?.code || error?.message || "connection failed";
    const hint = new URL(endpoint).port === "4317" ? ". Port 4317 is usually gRPC; Squad sends OTLP over HTTP, usually on port 4318" : "";
    throw Object.assign(new Error(`Could not reach the collector: ${reason}${hint}`), { retryable: true });
  }
  const answer = await response.text().catch(() => "");
  if (!response.ok) {
    const after = Number(response.headers.get("retry-after"));
    const detail = response.status >= 300 && response.status < 400 ? " (it redirects; enter the final address)" : "";
    throw Object.assign(new Error(`The collector answered ${response.status}${response.statusText ? ` ${response.statusText}` : ""}${detail}`),
      { status: response.status, retryable: RETRYABLE.has(response.status), retryAfterMs: Number.isFinite(after) && after > 0 ? after * 1000 : 0 });
  }
  let partial = null;
  try { partial = JSON.parse(answer || "{}").partialSuccess; } catch { /* a protobuf or empty answer */ }
  const rejected = Number(partial?.rejectedLogRecords || partial?.rejectedSpans || partial?.rejectedDataPoints || 0);
  return { rejected, message: String(partial?.errorMessage || "").slice(0, 300) };
}

/**
 * Batches one signal's items and posts them. `build(items)` makes the payload.
 * Never blocks or throws to the caller; memory is bounded: past `maxQueued`
 * the oldest items go, and they are counted.
 */
export class OtlpQueue {
  constructor({ build, exporter = {}, flushIntervalMs = 2000, maxBatch = 200, maxQueued = MAX_QUEUED }) {
    Object.assign(this, { build, exporter, flushIntervalMs, maxBatch, maxQueued });
    this.pending = [];
    this.timer = null;
    this.sending = null;
    this.failures = 0;
    this.resetStatus();
  }

  resetStatus() { this.sent = 0; this.dropped = 0; this.lastError = ""; this.lastSentAt = ""; }
  get enabled() { return Boolean(this.exporter?.endpoint); }

  /** A new destination never receives what was queued for the old one. */
  configure(exporter) {
    clearTimeout(this.timer); this.timer = null;
    this.exporter = exporter || {}; this.pending = []; this.failures = 0;
    this.resetStatus();
  }

  push(item) {
    if (!this.enabled) return;
    this.pending.push(item);
    this.trim();
    if (this.pending.length >= this.maxBatch && !this.failures) void this.flush();
    else this.schedule();
  }

  trim() {
    const extra = this.pending.length - this.maxQueued;
    if (extra > 0) { this.pending.splice(0, extra); this.dropped += extra; }
  }

  schedule(delayMs = this.flushIntervalMs) {
    if (this.timer || !this.enabled) return;
    this.timer = setTimeout(() => { this.timer = null; void this.flush(); }, delayMs);
    this.timer.unref?.();
  }

  flush() {
    this.sending ??= this.sendAll().finally(() => { this.sending = null; });
    return this.sending;
  }

  async sendAll() {
    while (this.enabled && this.pending.length) {
      const exporter = this.exporter, batch = this.pending.splice(0, this.maxBatch);
      try {
        const { rejected, message } = await postOtlp(exporter, this.build(batch));
        if (exporter !== this.exporter) return;
        this.failures = 0; this.sent += batch.length - rejected; this.dropped += rejected;
        this.lastSentAt = new Date().toISOString();
        this.lastError = rejected ? `The collector refused ${rejected} records${message ? `: ${message}` : ""}` : "";
      } catch (error) {
        if (exporter !== this.exporter) return;
        this.failures += 1; this.lastError = error.message;
        if (!error.retryable) { this.dropped += batch.length; continue; }
        this.pending.unshift(...batch); this.trim();
        this.schedule(Math.max(error.retryAfterMs || 0, Math.min(this.flushIntervalMs * 2 ** this.failures, MAX_BACKOFF_MS)));
        return;
      }
    }
  }

  async close() { clearTimeout(this.timer); this.timer = null; await this.flush(); clearTimeout(this.timer); this.timer = null; }
}

const nano = (ms) => `${BigInt(Math.max(0, Math.round(ms))) * 1_000_000n}`;

export function encodeSpan({ traceId, spanId, parentSpanId = "", name, kind = 1, startMs, endMs, attributes = {}, events = [], error = false, message = "" }) {
  return {
    traceId, spanId, ...(parentSpanId ? { parentSpanId } : {}), name, kind,
    startTimeUnixNano: nano(startMs), endTimeUnixNano: nano(Math.max(startMs, endMs)),
    attributes: attributesFromObject(attributes),
    events: events.map((event) => ({ timeUnixNano: nano(event.at), name: event.name, attributes: attributesFromObject(event.attributes) })),
    status: error ? { code: 2, ...(message ? { message } : {}) } : {},
  };
}

export const tracesPayload = ({ resource, scope }, spans) => ({ resourceSpans: [{ resource: { attributes: attributesFromObject(resource) }, scopeSpans: [{ scope, spans }] }] });

/** A cumulative histogram with explicit buckets, one series per attribute set. */
export class Histogram {
  constructor({ name, unit, description, bounds, maxSeries = 1000 }) {
    Object.assign(this, { name, unit, description, bounds, maxSeries });
    this.series = new Map(); this.startMs = Date.now();
  }

  record(value, attributes = {}) {
    if (!Number.isFinite(value) || value < 0) return;
    const kept = Object.fromEntries(Object.entries(attributes).filter(([, item]) => item !== undefined && item !== null && item !== "").sort(([a], [b]) => (a < b ? -1 : 1)));
    let key = JSON.stringify(kept), labels = kept;
    // The specification's own answer to too many label sets.
    if (!this.series.has(key) && this.series.size >= this.maxSeries) { labels = { "otel.metric.overflow": true }; key = "overflow"; }
    const point = this.series.get(key) || { attributes: labels, count: 0, sum: 0, min: value, max: value, buckets: new Array(this.bounds.length + 1).fill(0) };
    point.count += 1; point.sum += value; point.min = Math.min(point.min, value); point.max = Math.max(point.max, value);
    const index = this.bounds.findIndex((bound) => value <= bound);
    point.buckets[index < 0 ? this.bounds.length : index] += 1;
    this.series.set(key, point);
  }

  encode(nowMs = Date.now()) {
    return {
      name: this.name, unit: this.unit, description: this.description,
      histogram: {
        aggregationTemporality: 2,
        dataPoints: [...this.series.values()].map((point) => ({
          attributes: Object.entries(point.attributes).map(([key, value]) => ({ key, value: anyValue(value) })),
          startTimeUnixNano: nano(this.startMs), timeUnixNano: nano(nowMs),
          count: String(point.count), sum: point.sum, min: point.min, max: point.max,
          bucketCounts: point.buckets.map(String), explicitBounds: this.bounds,
        })),
      },
    };
  }
}

export const metricsPayload = ({ resource, scope }, metrics) => ({ resourceMetrics: [{ resource: { attributes: attributesFromObject(resource) }, scopeMetrics: [{ scope, metrics }] }] });
