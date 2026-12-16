import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const base = "/api/teammate-suggestions";

// The owned event stream invalidates this snapshot. No new window poller.
export function useTeammateSuggestions(api, ready) {
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const version = useRef(0);
  const refresh = useCallback(async () => {
    if (!ready) return;
    const request = ++version.current;
    try {
      const data = await api(base);
      if (request === version.current) {
        setSnapshot(data);
        setError("");
      }
    } catch (err) {
      if (request === version.current) setError(err.message);
    }
  }, [api, ready]);

  useEffect(() => {
    if (ready) void refresh();
    else {
      setSnapshot(null);
      setError("");
    }
    return () => { version.current++; };
  }, [ready, refresh]);

  async function change(path, method, body) {
    const request = ++version.current;
    setBusy(true);
    try {
      const data = await api(base + path, { method, body: JSON.stringify(body) });
      if (request === version.current) {
        setSnapshot(data);
        setError("");
      }
      return data;
    } catch (err) {
      if (err.status === 409) void refresh();
      throw err;
    } finally {
      setBusy(false);
    }
  }

  const rows = useMemo(() => (snapshot?.suggestions || []).map(item => ({
    ...item, title: item.role, detail: item.reason, at: item.createdAt,
    who: item.source === "member" ? item.memberName : "Repeated work",
  })), [snapshot]);

  return {
    snapshot, rows, busy, error, refresh,
    setEnabled: enabled => change("", "PATCH", { enabled }),
    scan: () => change("/scan", "POST", {}),
    decide: (id, action, fields) => change("/" + id + "/" + action, "POST", fields),
  };
}
