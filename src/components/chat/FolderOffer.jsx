import { useContext, useEffect, useMemo, useState } from "react";

import { ConnectorChatContext } from "@/components/chat/ConnectorOffer";
import { FolderAccessCard } from "@/components/chat/FolderAccessCard";
import { continuationPrompt, foldersNeedingAccess, projectsWithFolder, refusedPaths } from "@/lib/folder-access";

/**
 * Folders a member said it can't reach (ADR-0362), whatever its engine: only
 * ones that exist and it isn't already given. Allow adds the folder to the
 * member's list and the member goes on.
 */
function Folders({ paths, chat, reason = "" }) {
  const { api, member, updateMember, onContinue } = chat;
  const [folders, setFolders] = useState([]);
  const [left, setLeft] = useState([]);
  const [error, setError] = useState("");
  const wanted = paths.join("\n");
  useEffect(() => {
    let live = true;
    api("/api/folders/check", { method: "POST", body: JSON.stringify({ paths: wanted.split("\n") }) })
      .then((data) => { if (live) setFolders(foldersNeedingAccess(null, "", (data?.folders || []).filter((entry) => entry.exists || entry.suggestion))); }, () => {});
    return () => { live = false; };
  }, [api, wanted]);
  const open = folders.filter((folder) => !left.includes(folder) && foldersNeedingAccess(member, member.workspace, [{ folder, allowed: true }]).length);
  async function decide(folder, decision) {
    setLeft((current) => [...current, folder]);
    if (decision !== "allow") return;
    setError("");
    try {
      await api("/api/folders/open", { method: "POST", body: JSON.stringify({ path: folder }) });
      await updateMember({ projects: projectsWithFolder(member, folder) });
      onContinue?.(continuationPrompt(folder));
    } catch (failure) { setError(failure?.message || String(failure)); setLeft((current) => current.filter((item) => item !== folder)); }
  }
  if (!open.length) return null;
  return <div>{reason ? <p className="text-sm">{reason}</p> : null}<FolderAccessCard folders={open} memberName={member.name} onDecide={decide} />{error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}</div>;
}

/** Under the conversation, when its last reply says a folder is out of reach. */
export function FolderOffer({ messages, className }) {
  const chat = useContext(ConnectorChatContext);
  const last = (messages || []).at(-1);
  const paths = useMemo(() => {
    if (!last || last.role === "user" || last.local || last.status === "loading" || /```folder\b/.test(last.body || "") || (last.folderRequests || []).length) return [];
    const request = [...messages].reverse().find((message) => message.role === "user")?.body || "";
    return refusedPaths(last.body, request);
  }, [last, messages]);
  if (!chat?.member || !paths.length) return null;
  return <div className={className}><Folders key={last.id} paths={paths} chat={chat} /></div>;
}

/** A member's own ```folder block: {"path":"~/code/site","reason":"…"} */
export function FolderRequest({ code }) {
  const chat = useContext(ConnectorChatContext);
  const wanted = useMemo(() => { try { const data = JSON.parse(code); return typeof data.path === "string" && data.path.trim() ? { path: data.path.trim().slice(0, 1000), reason: typeof data.reason === "string" ? data.reason.trim().slice(0, 240) : "" } : null; } catch { return null; } }, [code]);
  if (!wanted) return null;
  return chat?.member ? <Folders paths={[wanted.path]} reason={wanted.reason} chat={chat} /> : <p className="text-sm text-muted-foreground">{wanted.reason} <code>{wanted.path}</code></p>;
}
