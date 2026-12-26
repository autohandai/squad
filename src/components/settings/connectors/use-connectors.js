import { useCallback, useEffect, useRef, useState } from "react";

// Shared by Settings › Connectors and the offer in a chat (ADR-0360).
const POLL_MS = 1500;

export const connectorPath = (id, action = "") => `/api/connectors/${encodeURIComponent(id)}${action ? `/${action}` : ""}`;
const path = connectorPath;

export function openExternal(url) {
  // The desktop shell hands window.open to the system browser.
  try { window.open(url, "_blank", "noopener"); } catch { /* the row keeps an Open sign-in page button */ }
}

/** The connectors list, the Google client and the package runners, from the bridge. */
export function useConnectorsState(api) {
  const [state, setState] = useState({ connectors: [], googleClient: null, runtimes: {}, loaded: false, error: "" });
  const refresh = useCallback(async () => {
    try {
      const data = await api("/api/connectors");
      setState({ connectors: data.connectors || [], googleClient: data.googleClient || null, runtimes: data.runtimes || {}, loaded: true, error: "" });
      return data.connectors || [];
    } catch (failure) {
      setState((current) => ({ ...current, loaded: true, error: failure?.message || String(failure) }));
      return null;
    }
  }, [api]);
  const patch = useCallback((record) => {
    if (!record?.id) return;
    setState((current) => ({ ...current, connectors: current.connectors.some((item) => item.id === record.id) ? current.connectors.map((item) => (item.id === record.id ? record : item)) : [...current.connectors, record] }));
  }, []);
  const drop = useCallback((id) => setState((current) => ({ ...current, connectors: current.connectors.filter((item) => item.id !== id) })), []);
  useEffect(() => { void refresh(); }, [refresh]);
  return { ...state, refresh, patch, drop };
}

/**
 * Sign-ins in progress, per connector. Browser sign-ins finish at the
 * bridge's callback; this only polls until the connector reports signed in
 * and checked, so closing Settings never loses a sign-in.
 */
export function useSignIn(api, connectors, refresh) {
  const [state, setState] = useState({});
  const timers = useRef({});
  const stop = useCallback((id) => { clearTimeout(timers.current[id]); delete timers.current[id]; }, []);
  useEffect(() => () => Object.values(timers.current).forEach(clearTimeout), []);

  const poll = useCallback((id, startedAt) => {
    stop(id);
    timers.current[id] = setTimeout(async () => {
      let progress = null;
      try { progress = await api(path(id, "sign-in")); } catch { /* keep polling; the bridge may be restarting */ }
      const connector = progress?.connector;
      const signedIn = connector?.oauth?.status === "signed-in";
      const checked = signedIn && connector.lastTest && Date.parse(connector.lastTest.at) >= startedAt - 1000;
      if (checked || (progress && !progress.waiting && !signedIn) || progress?.error) {
        await refresh();
        setState((current) => {
          const next = { ...current };
          if (progress?.error || (!signedIn && connector?.oauth?.lastError)) next[id] = { ...current[id], error: progress?.error || connector.oauth.lastError };
          else delete next[id];
          return next;
        });
        stop(id);
        return;
      }
      if (progress?.mode === "device") setState((current) => ({ ...current, [id]: { ...current[id], ...progress, connector: undefined } }));
      poll(id, startedAt);
    }, POLL_MS);
  }, [api, refresh, stop]);

  const track = useCallback((id, started) => {
    setState((current) => ({ ...current, [id]: { mode: started.mode, url: started.url, userCode: started.userCode, verificationUri: started.verificationUri, error: "" } }));
    if (started.mode === "browser" && started.url) openExternal(started.url);
    poll(id, Date.now());
  }, [poll]);

  const begin = useCallback(async (id) => {
    try { track(id, await api(path(id, "sign-in"), { method: "POST" })); }
    catch (failure) { setState((current) => ({ ...current, [id]: { error: failure?.message || String(failure) } })); }
  }, [api, track]);

  const cancel = useCallback(async (id) => {
    stop(id);
    setState((current) => { const next = { ...current }; delete next[id]; return next; });
    await api(path(id, "sign-in"), { method: "DELETE" }).catch(() => {});
    await refresh();
  }, [api, refresh, stop]);

  const dismiss = useCallback((id) => setState((current) => { const next = { ...current }; delete next[id]; return next; }), []);
  return { state, track, begin, reopen: begin, cancel, dismiss, connectors };
}
