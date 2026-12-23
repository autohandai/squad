// Rewind (ADR-0350): the confirm dialog, and the one line that offers Undo.
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const SHOWN = 6;
const CHANGE = { restored: "goes back", returns: "comes back", removed: "is removed" };
const count = (total, one, many) => `${total} ${total === 1 ? one : many}`;

export function RewindDialog({ api, memberId, memberName, plan, onRewind, onClose }) {
  const [files, setFiles] = useState(null);
  const [checking, setChecking] = useState(true);
  const [withFiles, setWithFiles] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const requestId = plan.requestId;

  useEffect(() => {
    let closed = false;
    api(`/api/members/${encodeURIComponent(memberId)}/rewind?requestId=${encodeURIComponent(requestId)}`)
      .then((data) => { if (!closed) setFiles(data?.files || null); })
      // Not knowing the files never stops the chat from being rewound.
      .catch(() => {})
      .finally(() => { if (!closed) setChecking(false); });
    return () => { closed = true; };
  }, [api, memberId, requestId]);

  async function confirm() {
    setBusy(true); setError("");
    try { await onRewind(plan, { files: withFiles }); onClose(); }
    catch (failure) { setError(failure?.message || "Squad could not rewind this chat."); setBusy(false); }
  }

  const stay = files?.stay || [];
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent data-testid="rewind-dialog">
        <DialogHeader>
          <DialogTitle>Rewind to before this message?</DialogTitle>
          <DialogDescription>
            {plan.after ? `Your message and the ${plan.after === 1 ? "message" : `${plan.after} messages`} after it leave this chat` : "Your message leaves this chat"}, and {memberName} no longer has them in mind. Your words go back in the box to change. The whole chat stays in History.
          </DialogDescription>
        </DialogHeader>
        {files?.total ? (
          <div className="text-sm">
            <label className="flex items-start gap-2.5">
              <Checkbox className="mt-0.5" checked={withFiles} onCheckedChange={(value) => setWithFiles(value === true)} disabled={busy} />
              <span>Also put back {count(files.total, "file", "files")} changed during those replies</span>
            </label>
            <ul className="mt-2 max-h-48 overflow-y-auto pl-6.5 text-xs leading-5 text-muted-foreground" title={files.folder}>
              {files.files.slice(0, SHOWN).map((file) => <li key={file.path} className="break-all"><span className="font-mono text-foreground/85">{file.path}</span> {CHANGE[file.change]}</li>)}
              {files.total > SHOWN ? <li>and {files.total - SHOWN} more</li> : null}
              {stay.length ? <li className="mt-1">{stay.length === 1 ? <><span className="break-all font-mono">{stay[0]}</span> was changed since and stays as it is.</> : `${stay.length} files were changed since and stay as they are.`}</li> : null}
            </ul>
          </div>
        ) : null}
        <p className="text-xs leading-5 text-muted-foreground">
          {checking ? "Checking which files changed…" : `${files?.total ? "Other files" : "Files"}, saved memories, and anything sent or posted elsewhere stay as they are.`}
        </p>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="button" onClick={confirm} disabled={busy}>{busy ? "Rewinding…" : "Rewind"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Above the box until the next message is sent. */
export function RewindNotice({ rewound, onUndo, className = "" }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!rewound) return null;
  async function undo() {
    setBusy(true); setError("");
    try { await onUndo(); }
    catch (failure) { setError(failure?.message || "Squad could not undo this."); }
    finally { setBusy(false); }
  }
  const stayed = rewound.files?.stay?.length || 0;
  return (
    <p className={`flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground ${className}`} role="status" data-testid="rewind-notice">
      <span>{error || `Rewound${rewound.files?.total ? `, and ${count(rewound.files.total, "file", "files")} put back` : ""}${stayed ? ` (${stayed} changed since and stayed)` : ""}. The whole chat is in History.`}</span>
      <Button type="button" size="sm" variant="ghost" className="h-6 px-1.5 text-xs" onClick={undo} disabled={busy}>{busy ? "Undoing…" : "Undo"}</Button>
    </p>
  );
}
