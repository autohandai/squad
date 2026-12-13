# ADR-0296: One run-status vocabulary, and a stopped turn stays stopped

Status: accepted, 2026-11-30. From the implicit state machine review
(`docs/research/implicit-state-machines.md` on
`research/implicit-state-machines`, finding D17 and cross-cutting finding 2,
top ten #3).

## Context

A member run is queued, launching or running, then completed, failed,
stopped or interrupted. Nothing named that list once:

- **The live list was copied eight times in JS** (counted by
  `scripts/check-run-status.mjs` on `main` at `3f6e019`): `isLiveRun` and the
  usage `activeSessions` in `server.mjs`, `server/runs/history.mjs`,
  `server/members/presence.mjs` (whose comment said it mirrors App.jsx),
  `server/control-plane/control-plane.mjs`, `src/App.jsx`,
  `src/lib/execution-panel.js`, and `src/lib/chat-recovery.js`, which also
  listed `starting`, a status no run takes. The bridge's analytics counted
  only `queued` and `running` as active.
- **The Rust daemon disagreed.** `run_is_active` in `daemon/src/daemon.rs`
  and the run counter in `daemon/src/analytics.rs` had no `launching`, so a
  launching run was idle to the daemon and working to the bridge.
- **A stopped turn was rewritten.** `finishChatRun` let a stopped run
  through on purpose (`const stoppedAlready = run.status === "stopped"`) to
  record the late result's details, then overwrote the status with
  `result.declined ? "stopped" : gaveUp ? "failed" : "completed"`. `stopRun`
  had already emitted `stopped`, and `emitRunFinished` dedupes on
  `finishedEventAt`, so routines, notifications and the phone recorded
  stopped while run history said completed. The SDK and external-harness
  paths had the same hole after `await finishRunChannelActions(…)`: a Stop
  during that await was overwritten with completed. Five places assigned a
  finished status, each with its own guard.

## Decision

- **`src/lib/run-status.js` is the vocabulary**: `LIVE_RUN_STATUSES`,
  `FINISHED_RUN_STATUSES`, `RUN_STATUSES`, `isLiveRunStatus`, and
  `nextRunStatus(from, to)`, which lets a live run take any status and a
  finished run none. It follows the server Goals module's `transition()`
  (refuse from terminal). Every JS copy above now imports it.
- **One move in the bridge.** `moveRun(run, status)` in `server.mjs` goes
  through `nextRunStatus` and returns false when refused. The SDK, CLI and
  external-harness finish paths, `stopRun` and `finishChatRun` all use it,
  so a finished run never changes status again.
- **A late result on a stopped turn** still fills in its trace, duration
  and command, and keeps what the engine said as `run.lateReply`; `reply`,
  `status` and `finishedAt` stay as Stop left them.
- **The daemon reads `LIVE_RUN_STATUSES`** (`daemon/src/daemon.rs`, now with
  `launching`), and `scripts/check-run-status.mjs` fails if it differs from
  the JS list, if the daemon or analytics spell their own run list again, or
  if any JS file under `server/`, `server.mjs`, `src/lib` or `src/App.jsx`
  declares an array of run statuses holding all three live ones.

## Consequences

- `check-run-status.mjs` (in `check:state-machines`) is the table test and the
  drift guard. It failed before the change on the missing module, then on
  each copy listed above. `check:chats`, `check:queues`, `check:routines`,
  `check:chat-recovery`, `check:control-plane` and `check:goal-bridge` still
  pass. No check drives a real Stop racing a late result through the bridge;
  that path is covered by the transition table and by reading the code.
- `lateReply` is in memory only; run history does not persist it.
- The drift guard is a pattern match. A list written another way (a `Set` of
  two statuses plus a third `includes`) would slip past it.
- Left: task, job and mission-control row statuses (`pending`,
  `handoff-pending`, `in-progress`) are other vocabularies and keep their
  own lists. The `rejectedRuns` count in the usage snapshot and the daemon's
  analytics still counts a status no run takes; it is always 0 and was left
  so the response shape doesn't change. The daemon tray's job list
  (`desktop_tray.rs`) reads job statuses, not runs, and was not touched.
- The phone's run vocabulary (cross-cutting finding 1, a contract enum shared
  with squad-mobile) is not part of this change.
