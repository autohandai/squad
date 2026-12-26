import { useEffect, useMemo } from "react";

/**
 * Leaves the bridge a copy of the decisions only this window keeps (folder
 * requests and handoffs), so connected apps can say they are waiting
 * (ADR-0356). Sent when the lists change, never on a timer.
 */
export function useWindowApprovals(api, ready, { folders, handoffs }) {
  const body = useMemo(() => JSON.stringify({
    folders: folders.map((row) => ({ id: row.request.id, memberId: row.memberId, folder: row.folder, prompt: row.request.prompt || "", createdAt: row.at })),
    handoffs: handoffs.map((row) => ({ id: row.id, memberId: row.task?.currentOwnerId || row.task?.agentId || "", title: row.title, detail: [row.who, row.detail].filter(Boolean).join(": "), createdAt: row.at })),
  }), [folders, handoffs]);
  useEffect(() => {
    if (!ready) return undefined;
    const timer = setTimeout(() => { void api("/api/window-approvals", { method: "PUT", body }).catch(() => {}); }, 400);
    return () => clearTimeout(timer);
  }, [api, ready, body]);
}
