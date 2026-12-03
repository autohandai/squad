// "A scheduled job finished" for whoever tells the person (ADR-0326).
//
// The routines route announces every finished routine run here once, after
// the run is saved, whether the bridge ran it or a Squad window did. The
// desktop notification already comes from the member run's own
// `run.finished` (server/notify/policy.mjs); this hook is for a channel that
// is not the bridge's event bus, such as iPhone push (lane/push-approvals):
//
//   import { onScheduledJobFinished } from "../routines/finished-hook.mjs";
//   const stop = onScheduledJobFinished(async (job) => { ... });
//
// A listener that throws or rejects is logged by the caller's `onError` and
// never stops the others or the run's bookkeeping.
//
// job {
//   jobId, runId, memberId, memberName, title,
//   status: "completed" | "failed" | "stopped",
//   trigger: "schedule" | "manual" | "webhook" | "email",
//   preview,          the reply's first 400 characters ("" on failure)
//   reason,           why it failed or stopped ("" when completed)
//   scheduledFor,     ISO occurrence time
//   finishedAt,       ISO
//   lateMinutes,      > 0 when the Mac slept through the occurrence
// }

const listeners = new Set();

export function onScheduledJobFinished(listener) {
  if (typeof listener !== "function") throw new TypeError("listener must be a function");
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export async function announceScheduledJobFinished(job, { onError = () => {} } = {}) {
  const frozen = Object.freeze({ ...job });
  await Promise.all([...listeners].map(async (listener) => {
    try {
      await listener(frozen);
    } catch (error) {
      onError(error);
    }
  }));
}

/** For checks: how many listeners are registered. */
export function scheduledJobListenerCount() {
  return listeners.size;
}
