# ADR-0354: Every agent turn is a trace, and Settings sends it

2026-12-26

## Context

The owner asked for full OpenTelemetry support for all agents. Squad wrote every
line of every run as an OTLP log record, which looked like support. Reading it
as an operator would shows what was missing:

- Only logs. Nothing said how long a turn or a tool took, how many tokens it
  used, or which tool a line came from.
- Export needed `OTEL_*` variables in the app's environment. An app opened from
  the Dock doesn't get them.
- Exporting sent everything, replies and command output included, with no
  way to leave them out.
- After three failed sends in a row, each later batch was dropped on its first
  failure. A refused key was retried like a busy server.
- The per-member activity trail was in OpenTelemetry's format but never sent.
- A chat turn that failed on Autohand Code recorded no usage event.

## Decision

- One trace per turn, built from the run every turn already is (ADR-0113), so
  no engine needs its own code. Tool calls are child spans. Names follow the
  GenAI conventions v1.38. Dreaming, project reviews and sessions started
  outside Squad have no such run and are observed where they start and end.
  The daemon does the same in Rust for the runs it starts itself.
- Two log records per turn, the two standard metrics, and the activity trail.
- **Settings → OpenTelemetry** holds address, headers and the text choice.
  Environment variables win, and the page then says so.
- Off by default. Without message text an allowlist decides what leaves, so a
  new attribute stays home until someone adds it. Error text counts as message
  text; `error.type` always goes.
- With environment variables, text is still included as before, so nobody's
  existing export loses lines. The standard variable turns it off.
- A saved key never follows to another server, is never shown again, and
  redirects are not followed.
- No OpenTelemetry SDK: OTLP/JSON is small, and the log format was already ours.

## What was learnt

- A run id was turned into a trace id by keeping its hex digits. For
  `external-claude-<session>-2` that kept the session and lost the number, so
  all prompts of a session would have shared one trace and one span id. Only a
  plain UUID is used directly now.
- Runs report their end before they log their error. Reading the reason at once
  gave `_OTHER`; it is read one microtask later.
- ACP agents may name a tool with its title ("Read /Users/…"), which is a path.
  Such names are sent as `tool`.

- The first draft of this record said the daemon runs no agent turns. It does,
  through `squad run`; reading `spawn_run_worker` showed it.

## Consequences

- Someone with `OTEL_EXPORTER_OTLP_ENDPOINT` set now also gets traces and
  metrics. `OTEL_TRACES_EXPORTER=none` and `OTEL_METRICS_EXPORTER=none` stop it.
- Member names, model and tool names leave even without message text.
- The GenAI conventions are not stable; attribute names may have to change.
- OTLP/JSON over HTTP only. A gRPC-only collector needs an HTTP receiver.
- Autohand Code reports no token use to Squad, so its turns have none.
  Model calls inside a turn are not spans: engines don't report them.
- Sessions started outside Squad report a tool only when it ends, so those spans
  have no duration.
- A turn running when Squad crashes leaves a "started" log and no span. What is
  still queued when Squad quits gets one short last try and is not kept.
- A member on another computer is reported by that computer's Squad.
- Runs the daemon starts (`squad run`) are one span without tools, tokens or an
  error reason: the daemon keeps their output as plain text. Its own service log
  is still exported through variables only.
- `web.otlp.jsonl` and the new trace file now rotate at 20 MB. Files of single
  runs are still kept.
- Tried with a local collector that records requests and a stand-in Codex, not
  with a commercial backend or a live model.

Checks: `check:otel`, `check:telemetry:browser`.
