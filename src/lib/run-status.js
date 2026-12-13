// A member run's status (ADR-0296): the one list, and the one move. The
// bridge, the browser and the presence module read it from here; the Rust
// daemon keeps LIVE_RUN_STATUSES in daemon/src/daemon.rs, which
// scripts/check-run-status.mjs compares with this file.
//
// A run moves among the live statuses and then to one finished status, and
// a finished status is final. Before this, a turn the person stopped was
// rewritten to completed or failed when the engine's late result landed, so
// routines, notifications and the phone said stopped while history said
// completed.

export const LIVE_RUN_STATUSES = Object.freeze(["queued", "launching", "running"]);
export const FINISHED_RUN_STATUSES = Object.freeze(["completed", "failed", "stopped", "interrupted"]);
export const RUN_STATUSES = Object.freeze([...LIVE_RUN_STATUSES, ...FINISHED_RUN_STATUSES]);

const LIVE = new Set(LIVE_RUN_STATUSES);
const FINISHED = new Set(FINISHED_RUN_STATUSES);
const KNOWN = new Set(RUN_STATUSES);
const normal = (status) => String(status || "").toLowerCase();

export function isLiveRunStatus(status) { return LIVE.has(normal(status)); }
export function isFinishedRunStatus(status) { return FINISHED.has(normal(status)); }

/**
 * The status a run at `from` takes when `to` arrives, or null when it may
 * not move: `to` is not a run status, or `from` is already finished. A run
 * with no status yet takes any status.
 */
export function nextRunStatus(from, to) {
  if (!KNOWN.has(to)) return null;
  if (!from) return to;
  return LIVE.has(normal(from)) ? to : null;
}
