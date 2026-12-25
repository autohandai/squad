# Observability

Autohand Squad writes logs and one trace per agent turn in OpenTelemetry's own
format, and can export traces, metrics and logs over OTLP/HTTP (ADR-0354). No SDK dependency is involved: the bridge
and the Rust runtime emit OTLP/JSON directly, so the files are readable by the
OpenTelemetry Collector's `otlpjsonfile` receiver and any backend that accepts
OTLP/JSON.

## Files

| File | Writer | Contents |
| --- | --- | --- |
| `~/.autohand/squad/logs/daemon.otlp.jsonl` | daemon (`autohand-squad-daemon`) | queue and run lifecycle, background job failures |
| `~/.autohand/squad/logs/tray.otlp.jsonl` | desktop launcher (`autohand-squad-ui`) | launch failures with the preflight detail |
| `<app state>/logs/web.otlp.jsonl` | web bridge (`server.mjs`) | startup, failed API requests, telemetry event mirrors |
| `<app state>/logs/traces.otlp.jsonl` | web bridge | one trace per agent turn |
| `<squad state>/logs/traces.otlp.jsonl` | daemon | one trace per run it starts itself |
| `<app state>/run-logs/<run id>.otlp.jsonl` | web bridge | every stdout / stderr / system line of a tracked run |

`<app state>` is `.autohand` inside the checkout during development and the
app state directory of an installed build. `AUTOHAND_SQUAD_LOGS_DIR` moves the
bridge's `logs/` directory.

Each line is one `ResourceLogs` envelope holding one `LogRecord`:

```json
{"resourceLogs":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"autohand-squad-web"}}]},
 "scopeLogs":[{"scope":{"name":"autohand.squad.web","version":"0.1.5"},
 "logRecords":[{"timeUnixNano":"1789948800000000000","observedTimeUnixNano":"1789948800000000000",
 "severityNumber":9,"severityText":"INFO","body":{"stringValue":"started autohand --path …"},
 "attributes":[{"key":"log.source","value":{"stringValue":"system"}},{"key":"autohand.run.id","value":{"stringValue":"run_x"}}],
 "traceId":"…32 hex…","spanId":"…16 hex…","droppedAttributesCount":0}]}]}]}
```

`web.otlp.jsonl` and `traces.otlp.jsonl` become `<name>.1` at 20 MB, replacing
the previous one.

Run records use the run id as the trace id, so every line of a run correlates
in a backend without extra joins.

The plain-text captures stay as they were: `server.log`, `tray.log`,
`web-server.log` are raw child-process output for `Open Logs` and the
`/logs` endpoint. `telemetry.jsonl` keeps its analytics event contract; each
event is additionally mirrored as a log record with an `event.name` attribute.

### Attributes

| Attribute | Where | Meaning |
| --- | --- | --- |
| `log.source` | run logs | `stdout`, `stderr`, or `system` |
| `autohand.run.id` | run logs, daemon | run identifier (also the trace id) |
| `autohand.run.kind`, `autohand.harness`, `autohand.member.id`, `autohand.workspace` | run logs | what ran, on which engine, for whom, where |
| `event.name` | web | telemetry event mirrored as a log |
| `http.request.method`, `url.path`, `http.response.status_code`, `error.type` | web | failed API requests |
| `autohand.launch.detail` | launcher | preflight or bootstrap failure body |

Severity: stdout and system lines are `INFO`; stderr lines are `WARN`, or
`ERROR` when they mention an error, failure, panic, or fatal condition; daemon
messages that contain "failed" or "error" are `ERROR`; launcher failures are
`FATAL`.

## Agent turns

Every turn is a trace, on every engine: chats, channels, threads, automations,
goals, assigned runs, `squad run`, Dreaming, project reviews, and Claude Code or Codex
sessions started outside Squad when their hooks are installed. Names follow
OpenTelemetry's GenAI conventions (v1.38, still marked Development there).

| Span | Attributes |
| --- | --- |
| `invoke_agent <member>` | `gen_ai.agent.id`, `gen_ai.agent.name`, `gen_ai.provider.name`, `gen_ai.request.model`, `gen_ai.conversation.id`, `gen_ai.usage.*` (cached tokens count as input), `error.type`, `autohand.harness`, `autohand.run.id` / `kind` / `mode` / `status` / `tool_calls` / `cost_usd`, `autohand.channel.id`, `autohand.thread.id`, `autohand.routine.id` |
| `execute_tool <tool>` | `gen_ai.tool.name`, `gen_ai.tool.call.id`, `error.type`, `autohand.tool.unfinished` |

A fallback and a permission request are events on the turn's span.
`error.type` is `quota`, `sign-in`, `timeout`, `overload`, `startup`, `model`,
`runtime` or `_OTHER`; for a tool, `tool_error`.

Metrics: `gen_ai.client.operation.duration` (turns and tools, seconds) and
`gen_ai.client.token.usage`, sent every 60 seconds
(`OTEL_METRIC_EXPORT_INTERVAL`) while there is something new.

Logs: `agent.turn.started`, `agent.turn.finished`, each member's activity trail
(scope `autohand.squad.activity`) and, with message text on, every run line.
A line a tool wrote carries that tool's span id.

## Export

**Settings → OpenTelemetry** takes the address, headers and whether to include
message text. It is saved owner-only in `<squad state>/telemetry-export.json`,
with header values never returned to the app. Changes apply at once.

Without message text, only allowlisted attributes leave
(`server/telemetry/privacy.mjs`): no replies, prompts, commands, paths, tool
output or error text. The files on this computer always keep everything.

The standard variables, set for the app or `bun run dev`, win over Settings:

| Variable | Effect |
| --- | --- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | base URL of an OTLP/HTTP receiver; the signal's path is appended |
| `OTEL_EXPORTER_OTLP_{LOGS,TRACES,METRICS}_ENDPOINT` | full URL for one signal, takes precedence |
| `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_EXPORTER_OTLP_{LOGS,TRACES,METRICS}_HEADERS` | `key=value,key=value` request headers |
| `OTEL_EXPORTER_OTLP_TIMEOUT` | request timeout in milliseconds (default 10000) |
| `OTEL_{LOGS,TRACES,METRICS}_EXPORTER=none`, `OTEL_SDK_DISABLED=true` | turn one signal, or all, off |
| `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT=false` | leave message text out. With variables it is included otherwise, as before |
| `OTEL_SERVICE_NAME`, `OTEL_RESOURCE_ATTRIBUTES` | `service.name` and extra resource attributes |
| `OTEL_LOG_LEVEL` | minimum severity written and exported (default `INFO`) |

Batches go every two seconds or 200 records, as OTLP/JSON over HTTP (no gRPC,
no protobuf). 429, 502, 503, 504 and connection failures are retried with
backoff; other answers are not. Up to 5000 records wait per signal, then the
oldest are dropped and counted. Redirects are not followed.

A run the daemon starts itself (`squad run`) is sent by the daemon to the same
place: one `invoke_agent` span and its `agent.turn.finished` record, with kind
`daemon`, no tools and no tokens. Its own service log (`daemon.otlp.jsonl`) is
exported only through the variables.

While traces are exported, Squad gives Claude Code, Codex and ACP agents a
`TRACEPARENT`. An engine that has its own OpenTelemetry turned on can then join
its spans to the turn; for Claude Code that is `CLAUDE_CODE_ENABLE_TELEMETRY=1`
and its own `OTEL_*` variables. Squad does not turn it on, and warm Autohand
Code sessions don't get one.

To tail the files instead of exporting, point a Collector at them:

```yaml
receivers:
  otlpjsonfile:
    include:
      - ~/.autohand/squad/logs/*.otlp.jsonl
      - ~/.autohand/squad/app/run-logs/*.otlp.jsonl
```

## Checks

```bash
bun run check:otel               # log format, export queue, real turns to a local collector
bun run check:telemetry:browser  # the same, with the Settings page
cd daemon && cargo test otel
```
