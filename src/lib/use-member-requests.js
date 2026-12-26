import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const base = "/api/member-requests";

/**
 * Changes members asked to make that wait for the person (ADR-0357). Read once,
 * then again whenever the owned event stream says it changed; no poller.
 */
export function useMemberRequests(api, ready) {
  const [requests, setRequests] = useState([]);
  const version = useRef(0);
  const refresh = useCallback(async () => {
    if (!ready) return;
    const request = ++version.current;
    try {
      const data = await api(base);
      if (request === version.current) setRequests(data.requests || []);
    } catch { /* The list it has stays; the next change reads again. */ }
  }, [api, ready]);
  useEffect(() => {
    if (ready) void refresh();
    else setRequests([]);
    return () => { version.current++; };
  }, [ready, refresh]);
  const rows = useMemo(() => requests.map((item) => ({ ...item, title: item.summary, detail: "Waits for your answer", who: item.memberName, at: item.createdAt })), [requests]);
  const decide = useCallback(async (id, action) => {
    try { return await api(`${base}/${id}/${action}`, { method: "POST", body: "{}" }); }
    finally { void refresh(); }
  }, [api, refresh]);
  return { rows, refresh, decide };
}
