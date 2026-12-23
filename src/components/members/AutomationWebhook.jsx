import { useId, useState } from "react";
import { Check, Copy } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { copyText } from "@/lib/copy-text";
import { webhookCurlExample } from "@/lib/routines";
import { cn } from "@/lib/utils";
import { WEBHOOK_SOURCES, webhookSource } from "@/lib/webhook-sources";

/** `text` is what to copy, or a function that fetches it when pressed. */
function CopyButton({ text, label, className }) {
  const [state, setState] = useState("idle");
  async function copy() {
    const value = typeof text === "function" ? await text().catch(() => "") : text;
    const done = Boolean(value) && await copyText(value);
    setState(done ? "copied" : "failed");
    setTimeout(() => setState("idle"), 1600);
  }
  return (
    <Button type="button" variant="ghost" size="sm" className={cn("h-7 gap-1.5 px-2 text-xs text-muted-foreground", className)} onClick={copy} disabled={!text}>
      {state === "copied" ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
      <span aria-live="polite">{state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : label}</span>
    </Button>
  );
}

function relative(iso, now = Date.now()) {
  const at = Date.parse(iso || "");
  if (!Number.isFinite(at)) return "";
  const minutes = Math.round((now - at) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/**
 * A webhook automation's URL (ADR-0254): the secret URL in mono with Copy,
 * an example curl, how often it was called, and New URL / Turn off. The URL
 * is on this computer's bridge; the line under it says how a service on the
 * internet reaches it. Plain text and a thin rule, no box.
 *
 *   webhook   the bridge's public webhook ({ active, url, calls, lastCalledAt,
 *             maxBodyBytes, maxCallsPerMinute }), or null before the first save
 *   onChange  saves { source, events, contains, signingSecret, public } at once
 *             (ADR-0349); without it the source is read-only
 *   onReadSecret  answers GitHub's signing secret, asked for only on Copy
 */
export function AutomationWebhook({ webhook, onRotate, onRevoke, onChange, onReadSecret, memberName = "the member", className }) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  async function act(kind, action) {
    if (!action) return;
    setBusy(kind);
    setError("");
    try {
      await action();
    } catch (problem) {
      setError(problem?.message || "That did not work.");
    } finally {
      setBusy("");
    }
  }

  if (!webhook) {
    return (
      <p className={cn("text-sm leading-6 text-muted-foreground", className)} data-testid="automation-webhook-pending">
        Squad makes a private URL for this automation when you save it. Then choose GitHub, Slack or anything that sends JSON. Each call starts {memberName}, with what was sent as context.
      </p>
    );
  }

  const url = webhook.publicUrl || webhook.url;
  const source = webhookSource(webhook.source);
  const signed = source.id !== "webhook";
  const curl = webhookCurlExample(url);
  const kb = Math.round((webhook.maxBodyBytes || 65536) / 1024);
  const usage = webhook.calls ? `Called ${webhook.calls} ${webhook.calls === 1 ? "time" : "times"}, last ${relative(webhook.lastCalledAt)}` : "Not called yet";

  return (
    <div className={cn("grid gap-3", className)} data-testid="automation-webhook">
      {webhook.active ? (
        <>
          {onChange ? <WebhookSourceFields key={source.id} webhook={webhook} source={source} busy={busy} onReadSecret={onReadSecret} onSave={(patch) => act("change", () => onChange(patch))} /> : null}
          <div className="grid gap-1">
            <div className="flex items-start gap-2">
              <code className="min-w-0 flex-1 select-all break-all font-mono text-xs leading-5 text-foreground" data-testid="automation-webhook-url">{url}</code>
              <CopyButton text={url} label="Copy URL" className="-mt-1 shrink-0" />
            </div>
            <p className="text-xs text-muted-foreground">{usage} · JSON up to {kb} KB · {webhook.maxCallsPerMinute || 10} calls a minute · one run at a time</p>
          </div>
          {signed ? null : <div className="grid gap-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">Try it</span>
              <CopyButton text={curl} label="Copy" />
            </div>
            <pre className="overflow-x-auto border-l-2 border-border pl-3 font-mono text-[11px] leading-5 text-muted-foreground" data-testid="automation-webhook-curl">{curl}</pre>
          </div>}
          <p className="text-xs leading-5 text-muted-foreground">
            {webhook.publicUrl
              ? "Anyone with this URL can call it, so treat it like a password. Squad’s server keeps each call for up to 7 days, until this computer collects it."
              : "This URL is on this computer. A service on the internet reaches it only through a tunnel you already run, such as your secure tunnel in Settings › Computers. Treat it like a password."}
          </p>
        </>
      ) : (
        <p className="text-sm text-muted-foreground" data-testid="automation-webhook-off">The URL is turned off. Calls answer “not found” until you make a new one.</p>
      )}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {onRotate || onRevoke ? (
        <div className="flex flex-wrap items-center gap-1">
          {onRotate ? (
            <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" disabled={Boolean(busy)} onClick={() => act("rotate", onRotate)}>
              {busy === "rotate" ? <Spinner className="size-3.5" /> : null}
              {webhook.active ? "New URL" : "Make a new URL"}
            </Button>
          ) : null}
          {onRevoke && webhook.active ? (
            <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs text-destructive hover:text-destructive" disabled={Boolean(busy)} onClick={() => act("revoke", onRevoke)}>
              {busy === "revoke" ? <Spinner className="size-3.5" /> : null}
              Turn off URL
            </Button>
          ) : null}
          {webhook.active && onRotate ? <span className="text-xs text-muted-foreground">New URL stops the old one at once.</span> : null}
        </div>
      ) : null}
    </div>
  );
}

const SETUP = {
  github: "In the repository, open Settings › Webhooks › Add webhook. Paste the URL and the secret, choose application/json, then select the same events there.",
  slack: "In your Slack app, open Event Subscriptions. Paste the URL, then add the same events under Subscribe to bot events. Invite the app to the channel.",
};

/** Where calls come from and which of them count. Each control saves on its own, like New URL. */
function WebhookSourceFields({ webhook, source, busy, onSave, onReadSecret }) {
  const id = useId();
  const [contains, setContains] = useState(webhook.contains || "");
  const [secret, setSecret] = useState("");
  const events = webhook.events || [];
  const disabled = Boolean(busy);
  const saveSecret = async () => { await onSave({ signingSecret: secret }); setSecret(""); };
  // Return saves the field it is in, not the whole automation.
  const onReturn = (action) => (event) => { if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) { event.preventDefault(); action(); } };
  const saveContains = () => { if (contains.trim() !== (webhook.contains || "")) void onSave({ contains }); };
  return (
    <div className="grid gap-3" data-testid="automation-webhook-source">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">From</span>
          <Select value={source.id} onValueChange={(value) => onSave({ source: value })} disabled={disabled}>
            <SelectTrigger size="sm" className="min-w-44" aria-label="What calls this webhook"><SelectValue /></SelectTrigger>
            <SelectContent>{WEBHOOK_SOURCES.map((item) => <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>)}</SelectContent>
          </Select>
        </label>
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={Boolean(webhook.publicUrl)} onCheckedChange={(value) => onSave({ public: value })} disabled={disabled} aria-label="Reachable from the internet" data-testid="automation-webhook-public" />
          Reachable from the internet
          {busy === "change" ? <Spinner className="size-3.5" /> : null}
        </label>
      </div>
      {source.events.length ? (
        <>
          <fieldset className="flex flex-wrap gap-x-4 gap-y-2" disabled={disabled}>
            <legend className="sr-only">Events that start it</legend>
            {source.events.map((event) => (
              <label key={event.id} className="flex items-center gap-2 text-sm">
                <Checkbox checked={events.includes(event.id)} onCheckedChange={(on) => onSave({ events: on ? [...events, event.id] : events.filter((item) => item !== event.id) })} value={event.id} />
                {event.label}
              </label>
            ))}
          </fieldset>
          {events.length ? null : <p className="text-sm text-destructive">Choose at least one event, or nothing starts it.</p>}
          <div className="grid gap-1">
            <label htmlFor={`${id}-contains`} className="text-xs text-muted-foreground">Only when it contains (optional)</label>
            <Input id={`${id}-contains`} value={contains} maxLength={120} onChange={(event) => setContains(event.target.value)} onBlur={saveContains} onKeyDown={onReturn(saveContains)} placeholder="Any text" className="h-8 max-w-sm text-sm" />
          </div>
          {source.id === "github" ? (
            <p className="flex flex-wrap items-center gap-2 text-sm">Signing secret <CopyButton text={onReadSecret} label="Copy secret" /></p>
          ) : (
            <div className="grid gap-1">
              <label htmlFor={`${id}-secret`} className="text-xs text-muted-foreground">Signing secret, from Basic Information in your Slack app</label>
              <div className="flex max-w-sm gap-2">
                <Input id={`${id}-secret`} type="password" autoComplete="off" value={secret} onChange={(event) => setSecret(event.target.value)} onKeyDown={onReturn(() => { if (secret.trim()) void saveSecret(); })} placeholder={webhook.hasSecret ? "Saved. Paste a new one to replace it" : "Paste it here"} className="h-8 text-sm" />
                <Button type="button" variant="outline" size="sm" className="h-8" disabled={disabled || !secret.trim()} onClick={saveSecret}>Save secret</Button>
              </div>
              {webhook.hasSecret ? null : <p className="text-xs text-muted-foreground">Nothing from Slack is accepted until this is saved.</p>}
            </div>
          )}
          <p className="text-xs leading-5 text-muted-foreground">{SETUP[source.id]}{webhook.publicUrl ? "" : ` ${source.label} can only reach it when “Reachable from the internet” is on.`}</p>
        </>
      ) : null}
    </div>
  );
}
