import { useState } from "react";
import { UserRoundPlus } from "lucide-react";
import { SettingsNotice } from "@/components/settings/SettingsNotice";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldContent, FieldDescription, FieldTitle } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { PROFILE_LIMITS } from "@/lib/member-shaping";

export function TeammateSuggestionSetting({ suggestions, onReview }) {
  const [problem, setProblem] = useState("");
  const { snapshot, rows, busy, error, refresh, scan, setEnabled } = suggestions;
  const last = snapshot?.lastCheckedAt;
  const enabled = snapshot?.enabled === true;
  async function run(action) {
    setProblem("");
    try { await action(); } catch (err) { setProblem(err.message); }
  }

  return (
    <Field orientation="horizontal" className="items-start justify-between gap-6 py-4">
      <FieldContent className="min-w-0 max-w-xl gap-1.5">
        <FieldTitle><label htmlFor="suggest-teammates">Suggest teammates</label></FieldTitle>
        <FieldDescription>
          After three similar requests in 14 days, Squad checks locally for a missing role. Members can also suggest someone. You decide who joins in Inbox.
        </FieldDescription>
        {problem || error ? (
          <SettingsNotice title="Couldn’t update suggestions" detail={problem || error}>
            <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => void run(refresh)}>Reload suggestions</Button>
          </SettingsNotice>
        ) : enabled && last ? (
          <p role="status" className="text-xs text-muted-foreground">
            {rows.length ? "" : "No suggestions waiting. "}Last checked {new Date(last).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}.
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 empty:hidden">
          {rows.length > 0 && (
            <Button type="button" variant="link" size="sm" className="h-auto px-0 text-xs text-foreground" onClick={() => onReview(rows.length === 1 ? rows[0].id : null)}>
              {rows.length === 1 ? "Review suggestion" : "View " + rows.length + " suggestions in Inbox"}
            </Button>
          )}
          {enabled && <Button type="button" variant="link" size="sm" className="h-auto px-0 text-xs text-foreground" disabled={busy} onClick={() => void run(scan)}>
            {busy ? "Checking…" : "Check now"}
          </Button>}
        </div>
      </FieldContent>
      <Switch id="suggest-teammates" disabled={busy || !snapshot} checked={enabled} onCheckedChange={value => void run(() => setEnabled(value))} />
    </Field>
  );
}

export function TeammateReview({ suggestion, suggestions, onClose, onCreated }) {
  const [fields, setFields] = useState(() => ({ name: suggestion.name, role: suggestion.role, description: suggestion.description }));
  const [problem, setProblem] = useState("");
  const { busy, decide } = suggestions;
  function input(key) {
    return {
      id: "teammate-" + key, value: fields[key], maxLength: PROFILE_LIMITS[key], required: true,
      onChange: event => setFields({ ...fields, [key]: event.target.value }),
    };
  }
  async function submit(action) {
    if (busy) return;
    setProblem("");
    try {
      const result = await decide(suggestion.id, action, fields);
      onClose();
      if (result.memberId) onCreated(result.memberId);
    } catch (err) { setProblem(err.message); }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 pr-6 text-left"><UserRoundPlus className="size-4" />Suggested teammate</DialogTitle>
          <DialogDescription className="text-left [overflow-wrap:anywhere]">
            {suggestion.source === "member" && <span className="mb-1 block font-medium text-foreground">Suggested by {suggestion.memberName}</span>}
            {suggestion.reason}
          </DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={event => { event.preventDefault(); void submit("accept"); }}>
          <div className="grid gap-3 sm:grid-cols-[1fr_2fr]">
            <Field className="min-w-0 gap-1.5">
              <FieldTitle><label htmlFor="teammate-name">Name</label></FieldTitle>
              <Input {...input("name")} />
            </Field>
            <Field className="min-w-0 gap-1.5">
              <FieldTitle><label htmlFor="teammate-role">Role</label></FieldTitle>
              <Input {...input("role")} />
            </Field>
          </div>
          <Field className="gap-1.5">
            <FieldTitle><label htmlFor="teammate-description">What they’ll do</label></FieldTitle>
            <Textarea {...input("description")} rows={4} className="min-h-24 resize-y" />
          </Field>
          <p className="text-sm text-muted-foreground">
            Starts with <span className="text-foreground">Ask me first</span>. No project folders, connectors or routines are assigned.
          </p>
          {problem && <SettingsNotice>{problem}</SettingsNotice>}
          <DialogFooter className="border-t pt-4 sm:justify-between">
            <Button type="button" variant="ghost" disabled={busy} onClick={() => void submit("dismiss")}>Dismiss for 30 days</Button>
            <Button type="submit" disabled={busy || Object.values(fields).some(value => !value.trim())}>Create member</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
