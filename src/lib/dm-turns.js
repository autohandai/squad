// Direct-message turns in flight in this window, by member (ADR-0298).
//
// The stream runs in App (`sendChat`), but whether a member's turn was
// sending, and the AbortController that stops it, lived in the open Conversation
// view. Opening Channels or Settings mid-reply unmounted it while
// the stream went on, so back in the chat there was no Stop, the stream
// could not be aborted, and Enter sent a second turn instead of queueing.
// The registry lives as long as the window, so a remounted conversation
// reads the turn that is still going.

export function createTurnRegistry() {
  const turns = new Map();
  const listeners = new Set();
  let version = 0;
  const changed = () => { version++; for (const listener of listeners) listener(); };
  return {
    /** Starts a member's turn and returns the controller that stops it. */
    begin(agentId) {
      const controller = new AbortController();
      turns.set(agentId, controller);
      changed();
      return controller;
    },
    /** Ends the turn `controller` began; an older turn ending late is ignored. */
    end(agentId, controller) {
      if (turns.get(agentId) !== controller) return false;
      turns.delete(agentId);
      changed();
      return true;
    },
    /** Stop: aborts the member's turn. False when nothing is sending. */
    abort(agentId) {
      const controller = turns.get(agentId);
      if (!controller) return false;
      controller.abort();
      return true;
    },
    isSending(agentId) { return turns.has(agentId); },
    sending() { return Object.fromEntries([...turns.keys()].map((id) => [id, true])); },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    version() { return version; },
  };
}

/** The one registry for this window's direct-message turns. */
export const dmTurns = createTurnRegistry();

/** A signal that aborts when any of `signals` does (AbortSignal.any is too new for every WebView Squad runs in). */
export function anySignal(signals) {
  const controller = new AbortController();
  for (const signal of signals) {
    if (!signal) continue;
    if (signal.aborted) { controller.abort(signal.reason); break; }
    signal.addEventListener("abort", () => controller.abort(signal.reason), { once: true });
  }
  return controller.signal;
}

/**
 * Bounds a stream by `ms` as well as by the person's `signal`. `timedOut()`
 * tells a ceiling from a Stop. With no `ms` (a goal, which runs as long as it
 * needs) the person's signal is returned as it is.
 */
export function withCeiling(signal, ms) {
  if (!(ms > 0)) return { signal, timedOut: () => false, clear() {} };
  const ceiling = new AbortController();
  const timer = setTimeout(() => ceiling.abort(), ms);
  return {
    signal: anySignal([signal, ceiling.signal]),
    timedOut: () => ceiling.signal.aborted && !signal?.aborted,
    clear: () => clearTimeout(timer),
  };
}
