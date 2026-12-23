import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const counted = total => `${total} ${total === 1 ? "file" : "files"} changed`;
const lineTone = line => line.startsWith("+") && !line.startsWith("+++") ? "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300"
  : line.startsWith("-") && !line.startsWith("---") ? "bg-destructive/10 text-destructive"
    : line.startsWith("diff --git") ? "mt-3 font-medium text-foreground first:mt-0" : "text-muted-foreground";

/** What the member changed in this thread's own copy, and the person's choice to keep it (ADR-0346). */
export function ThreadChanges({ api, path, thread, member, onThread, onResolve }) {
  const { folder } = thread;
  const total = folder?.changes?.total || 0;
  const [open, setOpen] = useState(false);
  const [patch, setPatch] = useState(null);
  const [busy, setBusy] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const [accepted, setAccepted] = useState(0);
  const revision = JSON.stringify(folder?.changes || null);
  useEffect(() => { setOpen(false); setAccepted(0); setError(""); }, [thread.id]);
  useEffect(() => { setConfirming(false); }, [revision]);
  useEffect(() => { if (thread.working) setAccepted(0); }, [thread.working]);
  useEffect(() => {
    if (!open || !total) { setPatch(null); return undefined; }
    let cancelled = false;
    api(`${path}/changes`).then(result => { if (!cancelled) setPatch(result); }, problem => { if (!cancelled) setError(problem.message); });
    return () => { cancelled = true; };
  }, [api, path, open, total, revision]);

  async function act(action) {
    setBusy(action); setError("");
    try {
      const next = await api(`${path}/${action}`, { method: "POST", body: "{}" });
      if (action === "accept") { setAccepted(total); setOpen(false); }
      onThread(next);
      return next;
    } catch (problem) { setError(problem.message); return null; }
    finally { setBusy(""); setConfirming(false); }
  }
  async function resolve() {
    const next = await act("update");
    if (next?.folder?.conflicts?.length) await onResolve(`The project folder changed in the same places as this thread. I brought the newer edits into your copy and marked the conflicts in ${next.folder.conflicts.join(", ")}. Resolve them, keeping both sides' intent, and remove the markers.`);
  }

  if (!total && folder?.unread) return <section aria-label="Changes in this thread" className="flex flex-wrap items-center justify-between gap-2 border-t px-5 py-3">
    <p role="alert" className="min-w-0 flex-1 text-sm text-destructive">{error || `${member.name}'s changes could not be read. They are still in ${folder.path}.`}</p>
    <Button type="button" size="sm" variant="ghost" disabled={Boolean(busy) || thread.working} onClick={() => act(confirming ? "discard" : "update")}>{confirming ? "Discard changes" : "Try again"}</Button>
    {confirming ? null : <Button type="button" size="sm" variant="ghost" disabled={Boolean(busy) || thread.working} onClick={() => setConfirming(true)}>Discard</Button>}
  </section>;
  if (!total) return accepted ? <p role="status" className="border-t px-5 py-3 text-sm text-muted-foreground">{counted(accepted)} in {folder?.project || "the project folder"}. Nothing was committed.</p>
    : error ? <p role="alert" className="border-t px-5 py-3 text-sm text-destructive">{error}</p> : null;
  const { files, additions, deletions } = folder.changes;
  const blocked = Boolean(busy) || thread.working || thread.measuring;
  const clash = folder.clash?.length > 0;
  return <section aria-label="Changes in this thread" data-testid="thread-changes" className="border-t px-5 py-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <button type="button" className="text-left text-sm" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        <span className="font-medium">{counted(total)}</span>
        <span className="ml-2 text-xs text-muted-foreground">{additions ? `+${additions}` : ""}{additions && deletions ? " " : ""}{deletions ? `−${deletions}` : ""}{additions || deletions ? " · " : ""}{open ? "Hide" : "Review"}</span>
      </button>
      {confirming ? <div className="flex items-center gap-2"><span className="text-xs text-muted-foreground">Delete these changes?</span><Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)}>Keep</Button><Button type="button" size="sm" variant="outline" className="text-destructive" disabled={blocked} onClick={() => act("discard")}>Discard changes</Button></div>
        : <div className="flex items-center gap-2"><Button type="button" size="sm" variant="ghost" disabled={blocked} onClick={() => setConfirming(true)}>Discard</Button>{clash ? <Button type="button" size="sm" disabled={blocked} onClick={resolve}>{busy === "update" ? "Updating…" : `Ask ${member.name} to resolve`}</Button> : <Button type="button" size="sm" disabled={blocked} onClick={() => act("accept")}>{busy === "accept" ? "Accepting…" : "Accept"}</Button>}</div>}
    </div>
    <p className="mt-1 text-xs text-muted-foreground">{thread.working ? `${member.name} is still working.` : `Accept adds them to ${folder.project} as uncommitted edits.`}</p>
    {error ? <p role="alert" className="mt-2 text-sm text-destructive">{error}</p> : null}
    {open ? <div className="mt-3 max-h-[40vh] overflow-auto" data-testid="thread-changes-review">
      <ul className="divide-y text-xs">{files.map(file => <li key={file.path} className="flex items-center justify-between gap-3 py-1.5"><span className="min-w-0 break-all">{file.path}</span><span className="shrink-0 text-muted-foreground">{file.status === "repository" ? "new repository" : file.status}{file.additions ? ` +${file.additions}` : ""}{file.deletions ? ` −${file.deletions}` : ""}</span></li>)}</ul>
      {total > files.length ? <p className="py-1.5 text-xs text-muted-foreground">and {total - files.length} more</p> : null}
      {patch?.patch ? <pre className="mt-3 text-xs leading-5">{patch.patch.split("\n").map((line, index) => <span key={index} className={cn("block whitespace-pre-wrap break-all px-1", lineTone(line))}>{line || " "}</span>)}</pre> : null}
      {patch?.truncated ? <p className="py-1.5 text-xs text-muted-foreground">The rest is too long to show here. The files are in {folder.path}.</p> : null}
    </div> : null}
  </section>;
}
