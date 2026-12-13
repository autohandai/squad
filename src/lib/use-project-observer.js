import { useCallback, useEffect, useRef, useState } from "react";

/**
 * The main window publishes assignments; every chat may receive durable notices.
 * Whether projects are observed is the server's to keep: a window never sends
 * it on its own, so opening Squad elsewhere can't turn reviews back on. Only
 * `setObserving` does. `earlierOff` is an off this window kept before the
 * server did; it is sent once, and the server ignores it once a choice was made.
 */
export function useProjectObserver({ api, members, earlierOff, onEarlierOffSent, ready, signedIn, compact, onNotice }) {
  const [state, setState] = useState({ snapshot: null, error: "" });
  const callback = useRef(onNotice);
  const delivered = useRef(new Set());
  callback.current = onNotice;
  const assignments = JSON.stringify(members);
  useEffect(() => {
    if (!ready || compact || !signedIn) return;
    let cancelled = false;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const snapshot = await api("/api/project-observer", { method: "PUT", signal: controller.signal, body: JSON.stringify({ members: JSON.parse(assignments) }) });
        if (!cancelled) setState({ snapshot, error: "" });
      } catch (error) { if (!cancelled) setState(current => ({ ...current, error: error.message })); }
    }, 400);
    return () => { cancelled = true; clearTimeout(timer); controller.abort(); };
  }, [api, ready, compact, signedIn, assignments]);
  const send = useCallback(async (body) => {
    try {
      const snapshot = await api("/api/project-observer", { method: "PUT", body: JSON.stringify(body) });
      setState({ snapshot, error: "" });
      return true;
    } catch (error) { setState(current => ({ ...current, error: error.message })); return false; }
  }, [api]);
  const setObserving = useCallback((observeAssignedProjects) => send({ settings: { observeAssignedProjects }, chosen: true }), [send]);
  const sentOff = useRef(onEarlierOffSent);
  sentOff.current = onEarlierOffSent;
  useEffect(() => {
    if (!earlierOff || !ready || compact || !signedIn) return;
    let cancelled = false;
    void send({ earlierOff: true }).then(sent => { if (sent && !cancelled) sentOff.current?.(); });
    return () => { cancelled = true; };
  }, [earlierOff, ready, compact, signedIn, send]);
  useEffect(() => {
    if (!ready || !signedIn) return;
    let cancelled = false;
    let timer;
    async function poll() {
      try {
        const snapshot = await api("/api/project-observer");
        if (!cancelled) {
          setState({ snapshot, error: "" });
          for (const notice of snapshot.notices || []) {
            if (!notice?.id || delivered.current.has(notice.id)) continue;
            delivered.current.add(notice.id);
            callback.current?.(notice);
          }
        }
      } catch (error) { if (!cancelled) setState(current => ({ ...current, error: error.message })); }
      if (!cancelled) timer = setTimeout(poll, 15_000);
    }
    void poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [api, ready, signedIn]);
  return { ...state, setObserving };
}
