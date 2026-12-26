import { useState } from "react";
import { SettingsNotice } from "@/components/settings/SettingsNotice";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const HIDDEN = new Set(["request_id", "expected_revision"]);
const label = (key) => key.replace(/_ids$/, "s").replace(/_id$/, "").replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());

/** The request's own fields in words: member ids as names, nothing else changed. */
export function requestFields(args = {}, nameOf = () => "") {
  const word = (value) => {
    if (typeof value === "boolean") return value ? "Yes" : "No";
    if (Array.isArray(value)) return value.map(word).join(", ") || "None";
    if (value && typeof value === "object") return Object.entries(value).map(([key, entry]) => `${label(key)}: ${word(entry)}`).join(", ");
    return nameOf(String(value)) || String(value ?? "") || "Empty";
  };
  return Object.entries(args).filter(([key]) => !HIDDEN.has(key)).map(([key, value]) => ({ key, label: label(key), value: word(value) }));
}

/** One change a member asked to make: everything it would do, then Allow or Deny (ADR-0357). */
export function MemberRequestReview({ request, members = [], onDecide, onClose }) {
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState("");
  const fields = requestFields(request.args, (id) => members.find((member) => member.id === id)?.name || "");
  async function submit(action) {
    if (busy) return;
    setBusy(action); setProblem("");
    try { await onDecide(request.id, action); onClose(); }
    catch (error) { setProblem(error.message || "Could not save your answer."); setBusy(""); }
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto" showCloseButton={!busy} data-testid="member-request">
        <DialogHeader>
          <DialogTitle className="pr-6 text-left [overflow-wrap:anywhere]">{request.summary}</DialogTitle>
          <DialogDescription className="text-left">{request.memberName} asked to make this change. Nothing has changed yet.</DialogDescription>
        </DialogHeader>
        <dl className="grid gap-3 text-sm">
          {fields.map((field) => (
            <div key={field.key} className="grid gap-0.5 sm:grid-cols-[8rem_minmax(0,1fr)] sm:gap-3">
              <dt className="text-muted-foreground">{field.label}</dt>
              <dd className="max-h-48 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{field.value}</dd>
            </div>
          ))}
        </dl>
        {request.beyond ? <p className="text-sm text-amber-700 dark:text-amber-300">This grants {request.beyond}, more than {request.memberName} has.</p> : null}
        {problem ? <SettingsNotice>{problem}</SettingsNotice> : null}
        <DialogFooter className="border-t pt-4 sm:justify-between">
          <Button type="button" variant="ghost" disabled={Boolean(busy)} onClick={() => void submit("deny")}>Deny</Button>
          <Button type="button" disabled={Boolean(busy)} onClick={() => void submit("allow")}>{busy === "allow" ? "Applying…" : "Allow once"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
