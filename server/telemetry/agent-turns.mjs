// One trace per agent turn (ADR-0354), in OpenTelemetry's GenAI conventions:
//   invoke_agent <member>          the whole turn, whichever engine answers
//   └ execute_tool <tool>          each tool call, with its duration
// plus a "started" and a "finished" log record and the two standard metrics.
// Everything hangs off a run (ADR-0113), so chats, channels, automations, goals
// and background work are all covered. Nothing here holds message text.
import { randomBytes } from "node:crypto";
import { SEVERITY, spanIdFor, traceIdFor } from "../otel-logs.mjs";
import { Histogram, OtlpQueue, encodeSpan, metricsPayload, tracesPayload } from "./otlp.mjs";
import { safeToolName } from "./privacy.mjs";

const DURATION_BOUNDS = [0.01, 0.02, 0.04, 0.08, 0.16, 0.32, 0.64, 1.28, 2.56, 5.12, 10.24, 20.48, 40.96, 81.92];
// The specification's list ends at 82 s; agent turns run for minutes.
const TURN_BOUNDS = [...DURATION_BOUNDS, 163.84, 327.68, 655.36, 1310.72, 2621.44, 5242.88];
const TOKEN_BOUNDS = [1, 4, 16, 64, 256, 1024, 4096, 16384, 65536, 262144, 1048576, 4194304, 16777216, 67108864];
const MAX_TOOLS = 1000;
const MAX_EVENTS = 100;
const INTERNAL = 1;

const count = (source, ...keys) => { for (const key of keys) { const value = Number(source?.[key]); if (Number.isFinite(value) && value > 0) return Math.floor(value); } return 0; };

/** Input tokens include cached ones, as the convention asks; Claude reports them apart. */
export function tokenUsage(usage) {
  const cacheRead = count(usage, "cache_read_input_tokens"), cacheCreation = count(usage, "cache_creation_input_tokens");
  return {
    input: count(usage, "inputTokens", "input_tokens", "promptTokens", "prompt_tokens") + cacheRead + cacheCreation,
    output: count(usage, "outputTokens", "output_tokens", "completionTokens", "completion_tokens"),
    cacheRead: cacheRead || count(usage, "cached_input_tokens"), cacheCreation,
  };
}

const PROVIDERS = { claude: "anthropic", codex: "openai" };

export class AgentTelemetry {
  constructor({ logger, traceFile = "", logFile = "", exporters = {}, classify = () => "", now = Date.now, metricIntervalMs = 60_000, maxFileBytes = 0 }) {
    Object.assign(this, { logger, traceFile, logFile, classify, now, maxFileBytes });
    this.turns = new WeakMap();
    this.context = { resource: logger.resource, scope: logger.scope };
    this.traces = new OtlpQueue({ build: (spans) => tracesPayload(this.context, spans), exporter: exporters.traces });
    // Metrics are cumulative: one queued tick stands for "send what they are now".
    this.metrics = new OtlpQueue({ build: () => metricsPayload(this.context, this.encodeMetrics()), exporter: exporters.metrics, flushIntervalMs: metricIntervalMs, maxQueued: 2 });
    this.resetMetrics();
  }

  resetMetrics() {
    this.duration = new Histogram({ name: "gen_ai.client.operation.duration", unit: "s", description: "How long agent turns and tool calls take.", bounds: TURN_BOUNDS });
    this.tokens = new Histogram({ name: "gen_ai.client.token.usage", unit: "{token}", description: "Input and output tokens used by agent turns.", bounds: TOKEN_BOUNDS });
  }
  encodeMetrics() { return [this.duration, this.tokens].filter((metric) => metric.series.size).map((metric) => metric.encode(this.now())); }

  configure(exporters) {
    this.traces.configure(exporters.traces);
    this.metrics.configure(exporters.metrics);
    this.resetMetrics();
  }

  get exportEnabled() { return this.traces.enabled; }

  /** What an engine that speaks OpenTelemetry needs to join its own spans to this turn. */
  traceparent(runId) { return runId && this.exportEnabled ? `00-${traceIdFor(runId)}-${spanIdFor(runId)}-01` : ""; }

  start(run, { agentName = "" } = {}) {
    if (this.turns.has(run)) return;
    const turn = { agentName: String(agentName || "").slice(0, 120), tools: new Map(), spans: [], events: [], toolCount: 0, usage: null, costUsd: 0, done: false };
    this.turns.set(run, turn);
    this.log(run, turn, "agent.turn.started", SEVERITY.INFO, {});
  }

  /**
   * Read one stream event, in the engines' shape or the browser's. Returns the
   * span and attributes its log lines belong to, or null.
   */
  event(run, event) {
    const turn = this.turns.get(run);
    if (!turn || turn.done || !event) return null;
    const id = String(event.tool?.id || event.toolId || "");
    const name = String(event.tool?.name || event.toolName || "");
    if (event.type === "tool_start") {
      turn.toolCount += 1;
      const tool = { id, name: safeToolName(name || "tool"), spanId: randomBytes(8).toString("hex"), startMs: this.now() };
      if (id && turn.tools.has(id)) return this.link(turn.tools.get(id));
      turn.tools.set(id || `anonymous-${turn.toolCount}`, tool);
      return this.link(tool);
    }
    if (event.type === "tool_update" || event.type === "tool_end") {
      const key = this.openTool(turn, id, name);
      const tool = key === undefined ? null : turn.tools.get(key);
      if (event.type === "tool_update") return tool ? this.link(tool) : null;
      const ended = tool || { id, name: safeToolName(name || "tool"), spanId: randomBytes(8).toString("hex"), startMs: this.now(), untimed: true };
      if (!tool) turn.toolCount += 1;
      turn.tools.delete(key);
      this.endTool(run, turn, ended, { failed: event.success === false });
      return this.link(ended);
    }
    if (event.type === "permission_request") this.note(turn, "autohand.permission.requested", { "gen_ai.tool.name": event.tool ? safeToolName(event.tool?.name || event.tool) : "" });
    if (event.type === "usage" && event.usage) { turn.usage = event.usage; if (Number(event.costUsd) > 0) turn.costUsd = Number(event.costUsd); }
    return null;
  }

  openTool(turn, id, name) {
    if (id) return turn.tools.has(id) ? id : undefined;
    const open = [...turn.tools].filter(([, tool]) => tool.name === safeToolName(name));
    return open.at(-1)?.[0] ?? (turn.tools.size === 1 ? [...turn.tools.keys()][0] : undefined);
  }

  link(tool) { return { spanId: tool.spanId, attributes: { "gen_ai.tool.name": tool.name, "gen_ai.tool.call.id": tool.id } }; }

  /** A turn Squad doesn't keep as a run: a background review of a member's work. */
  async around({ id, ...identity }, agentName, work, signal) {
    const run = { id, ...identity, status: "running", startedAt: new Date(this.now()).toISOString(), logs: [] };
    this.start(run, { agentName });
    try {
      const result = await work();
      run.status = "completed";
      return result;
    } catch (error) {
      run.status = signal?.aborted ? "stopped" : "failed";
      run.logs.push({ source: "stderr", line: String(error?.message || error) });
      throw error;
    } finally { this.finish(run); }
  }

  /** The member's configured fallback took over. */
  fallback(run, { from = "", to = "", reason = "" } = {}) {
    const turn = this.turns.get(run);
    if (turn && !turn.done) this.note(turn, "autohand.fallback", { "autohand.fallback.from": from, "autohand.fallback.to": to, "error.type": reason });
  }

  note(turn, name, attributes) { if (turn.events.length < MAX_EVENTS) turn.events.push({ at: this.now(), name, attributes }); }

  endTool(run, turn, tool, { failed = false, unfinished = false }) {
    const endMs = this.now();
    if (turn.spans.length < MAX_TOOLS) turn.spans.push(encodeSpan({
      traceId: traceIdFor(run.id), spanId: tool.spanId, parentSpanId: spanIdFor(run.id), name: `execute_tool ${tool.name}`, kind: INTERNAL,
      startMs: tool.startMs, endMs, error: failed,
      attributes: { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": tool.name, "gen_ai.tool.call.id": tool.id, "autohand.harness": run.harness || "autohand",
        ...(failed ? { "error.type": "tool_error" } : {}), ...(unfinished ? { "autohand.tool.unfinished": true } : {}) },
    }));
    if (!tool.untimed && !unfinished) this.duration.record((endMs - tool.startMs) / 1000, { "gen_ai.operation.name": "execute_tool", "gen_ai.provider.name": this.provider(run), "gen_ai.tool.name": tool.name, "error.type": failed ? "tool_error" : "" });
  }

  provider(run) { return String(run.effectiveModel?.provider || PROVIDERS[run.harness] || run.harness || "autohand").toLowerCase(); }

  /**
   * The run reached its end. Safe to call more than once. Its callers log the
   * error in the same tick, after this, so the reading waits one microtask.
   */
  finish(run) {
    const turn = this.turns.get(run);
    if (!turn || turn.done) return;
    turn.done = true;
    const endMs = this.now();
    queueMicrotask(() => { try { this.complete(run, turn, endMs); } catch { /* telemetry never takes a turn down */ } });
  }

  complete(run, turn, endMs) {
    for (const tool of turn.tools.values()) this.endTool(run, turn, tool, { unfinished: true });
    turn.tools.clear();
    const startMs = Date.parse(run.startedAt) || endMs;
    const failed = run.status === "failed";
    const said = failed ? [...(run.logs || [])].reverse().find((row) => row.source === "stderr")?.line || "" : "";
    const errorType = failed ? this.classify(said) || "_OTHER" : "";
    const usage = tokenUsage(run.trace?.usage || turn.usage);
    const model = String(run.effectiveModel?.model || "");
    const provider = this.provider(run);
    const attributes = {
      ...this.identity(run, turn), "gen_ai.provider.name": provider, "gen_ai.request.model": model,
      "gen_ai.usage.input_tokens": usage.input || "", "gen_ai.usage.output_tokens": usage.output || "",
      "gen_ai.usage.cache_read.input_tokens": usage.cacheRead || "", "gen_ai.usage.cache_creation.input_tokens": usage.cacheCreation || "",
      "error.type": errorType, "autohand.run.status": run.status, "autohand.run.tool_calls": turn.toolCount || run.trace?.toolCalls?.length || 0,
      "autohand.run.cost_usd": turn.costUsd || run.trace?.costUsd || "",
    };
    const span = encodeSpan({
      traceId: traceIdFor(run.id), spanId: spanIdFor(run.id), name: turn.agentName ? `invoke_agent ${turn.agentName}` : "invoke_agent", kind: INTERNAL,
      startMs, endMs, attributes, events: turn.events, error: failed,
      message: this.logger.includeContent ? said.slice(0, 500) : "",
    });
    const spans = [span, ...turn.spans];
    if (this.traceFile) this.logger.appendLine(this.traceFile, `${JSON.stringify(tracesPayload(this.context, spans))}\n`, this.maxFileBytes);
    for (const item of spans) this.traces.push(item);

    const labels = { "gen_ai.operation.name": "invoke_agent", "gen_ai.provider.name": provider, "gen_ai.request.model": model, "gen_ai.agent.name": turn.agentName };
    this.duration.record((endMs - startMs) / 1000, { ...labels, "error.type": errorType || (run.status === "stopped" ? "stopped" : "") });
    if (usage.input) this.tokens.record(usage.input, { ...labels, "gen_ai.token.type": "input" });
    if (usage.output) this.tokens.record(usage.output, { ...labels, "gen_ai.token.type": "output" });
    if (!this.metrics.pending.length) this.metrics.push(true);

    this.log(run, turn, "agent.turn.finished", failed ? SEVERITY.ERROR : SEVERITY.INFO, { ...attributes, "autohand.run.duration_ms": endMs - startMs });
    turn.spans = []; turn.events = [];
  }

  identity(run, turn) {
    return {
      "gen_ai.operation.name": "invoke_agent", "gen_ai.agent.id": run.agentId || "", "gen_ai.agent.name": turn.agentName,
      "gen_ai.conversation.id": run.sessionId || run.trace?.sessionId || "",
      "autohand.harness": run.harness || "autohand", "autohand.run.id": run.id, "autohand.run.kind": run.kind || "run", "autohand.run.mode": run.mode || "",
      "autohand.member.id": run.agentId || "", "autohand.channel.id": run.channel?.channelId || run.channel?.id || "", "autohand.thread.id": run.channel?.threadId || "", "autohand.routine.id": run.routineId || "",
    };
  }

  log(run, turn, name, severityNumber, attributes) {
    this.logger.record({ file: this.logFile, maxFileBytes: this.maxFileBytes, body: name === "agent.turn.started" ? "agent turn started" : `agent turn ${run.status}`, severityNumber,
      traceId: traceIdFor(run.id), spanId: spanIdFor(run.id), attributes: { "event.name": name, ...this.identity(run, turn), ...attributes } });
  }

  async close() { await Promise.resolve(); await Promise.all([this.traces.close(), this.metrics.close()]); }
}
