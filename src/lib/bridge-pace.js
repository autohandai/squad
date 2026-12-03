// How often an open window asks the bridge for things that change (ADR-0322).
//
// The window mirrors runs, goals, queues, breaks, remote turns, work, routines
// and workflows by polling. Those polls ran every 1.8–5 s for as long as the
// window was open, about 260 requests a minute with nothing happening, and
// every answer re-rendered the app even when it was the same as the last.
//
// Now:
//   - while something is in flight (a member working, a live run, a reply
//     streaming into this window) every poll keeps its old interval, so live
//     progress looks exactly as before;
//   - at rest, a poll waits IDLE_POLL_MS, and the bridge's `state.changed`
//     event on the owned stream wakes every poll at once, so a message from
//     the phone, a routine starting or another window's edit shows up as fast
//     as before;
//   - without that stream (a read-only data view, or the stream dropped) the
//     old intervals stand.
// Pure, apart from the small shared pulse below; checked by
// scripts/check-bridge-pace.mjs.

export const IDLE_POLL_MS = 30_000;

/** The delay before a poll runs again. */
export function pollDelay(activeMs, { busy = false, live = false } = {}) {
  if (busy || !live) return activeMs;
  return Math.max(activeMs, IDLE_POLL_MS);
}

const LIVE_RUN_STATUSES = new Set(["queued", "running", "launching"]);

/** Whether anything the window mirrors is in flight. */
export function bridgeBusy({ presence = {}, runs = [], streams = 0, extra = false } = {}) {
  if (extra || streams > 0) return true;
  for (const entry of Object.values(presence || {})) if (entry?.state === "working" || entry?.activeRuns > 0) return true;
  for (const run of Array.isArray(runs) ? runs : []) if (LIVE_RUN_STATUSES.has(String(run?.status || "").toLowerCase())) return true;
  return false;
}

/**
 * Structural equality for JSON-shaped values. A poll whose answer equals what
 * the window already holds keeps the old reference, so React skips the render.
 */
export function sameValue(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let index = 0; index < a.length; index += 1) if (!sameValue(a[index], b[index])) return false;
    return true;
  }
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) if (!Object.prototype.hasOwnProperty.call(b, key) || !sameValue(a[key], b[key])) return false;
  return true;
}

/** A state updater that keeps the current value when the next one equals it. */
export const keepIfSame = (next) => (current) => (sameValue(current, next) ? current : next);

// ---------------------------------------------------------------------------
// The shared pulse: one place that knows whether the change stream is open,
// whether the window is busy, and who wants to hear about a change.

const pulse = { live: false, busy: () => false, listeners: new Set() };

export function setPulseLive(live) {
  const was = pulse.live;
  pulse.live = Boolean(live);
  // The stream dropped: every poll goes back to its old pace now, not after
  // its current idle wait.
  if (was && !pulse.live) wakePolls("stream-closed");
}
export function setPulseBusy(read) { pulse.busy = typeof read === "function" ? read : () => false; }
export function pulseState() { return { live: pulse.live, busy: Boolean(pulse.busy()) }; }
export function onBridgeChange(listener) { pulse.listeners.add(listener); return () => pulse.listeners.delete(listener); }
export function wakePolls(reason = "changed") { for (const listener of [...pulse.listeners]) { try { listener(reason); } catch { /* one poll cannot stop the others */ } } }

/**
 * Run `task` now and then again after `pollDelay(activeMs, pulse)`, and at
 * once whenever the bridge says something changed or the window becomes
 * visible. Overlapping runs are skipped. Returns the stop function.
 */
export function startPacedPoll(task, activeMs, { immediate = true, wakeGapMs = 250 } = {}) {
  let timer = null, running = false, stopped = false, lastRun = 0;
  const schedule = () => {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(run, pollDelay(activeMs, pulseState()));
  };
  async function run() {
    if (stopped) return;
    if (running) { schedule(); return; }
    running = true; lastRun = Date.now();
    try { await task(); } catch { /* the task reports its own failures */ }
    finally { running = false; schedule(); }
  }
  const wake = () => {
    if (stopped) return;
    // Several events in a burst run the task once.
    const wait = Math.max(0, wakeGapMs - (Date.now() - lastRun));
    clearTimeout(timer);
    timer = setTimeout(run, wait);
  };
  const unsubscribe = onBridgeChange(wake);
  const visible = () => { if (globalThis.document?.visibilityState === "visible") wake(); };
  globalThis.document?.addEventListener?.("visibilitychange", visible);
  if (immediate) void run(); else schedule();
  return () => {
    stopped = true;
    clearTimeout(timer);
    unsubscribe();
    globalThis.document?.removeEventListener?.("visibilitychange", visible);
  };
}
