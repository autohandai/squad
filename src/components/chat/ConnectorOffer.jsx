import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { ConnectorLogo } from "@/components/settings/connectors/ConnectorLogo";
import { connectorPath, useConnectorsState, useSignIn } from "@/components/settings/connectors/use-connectors";
import { connectorApp, connectorForRequest, connectorGap, continueRequest, declineOffer, installedConnector, offerDeclined } from "@/lib/connector-intent";
import { usesConnectors, withConnectors } from "@/lib/permission-policy";

const InstallDialog = lazy(() => import("@/components/settings/connectors/InstallDialog").then((module) => ({ default: module.InstallDialog })));

/**
 * What a connect card needs from the conversation it is in:
 * `{ api, member, updateMember(patch), onContinue(prompt), request }`.
 * `purpose: "routine"` asks before an automation is saved; nothing is sent then.
 * Without it (an old window, a preview) a card is only text.
 */
export const ConnectorChatContext = createContext(null);

/** The install dialog on one app, wherever the person is. Reports once it works. */
export function ConnectApp({ api, app, onClose, onReady, data }) {
  const [entry, setEntry] = useState(null);
  const [error, setError] = useState("");
  const signIn = useSignIn(api, data.connectors, data.refresh);
  const { refresh } = data;
  useEffect(() => {
    let live = true;
    api(`/api/connectors/catalog/entry?catalogId=${encodeURIComponent(app.id)}`).then((row) => { if (live) setEntry(row); }, (failure) => { if (live) setError(failure?.message || String(failure)); });
    return () => { live = false; };
  }, [api, app.id]);
  const saveGoogleClient = useCallback(async (client) => {
    await api("/api/connectors/google-client", { method: "PUT", body: JSON.stringify(client) });
    await refresh();
  }, [api, refresh]);
  async function close(open) {
    if (open) return;
    const connectors = await refresh();
    const ready = !connectorGap({ connectors, app, allowed: true });
    onClose(ready);
    if (ready) onReady?.();
  }
  if (error) return <p role="alert" className="mt-1 text-xs text-destructive">{app.name} couldn’t be opened: {error} <button type="button" className="underline underline-offset-2" onClick={onClose}>Close</button></p>;
  return entry ? <Suspense fallback={null}><InstallDialog api={api} entry={entry} open onOpenChange={close} onInstalled={data.patch} googleClient={data.googleClient} onGoogleClient={saveGoogleClient} signIn={signIn} /></Suspense> : null;
}

/**
 * An app a request needs (ADR-0360): one line under the conversation with the
 * single step that is missing. Saying yes also lets this member use
 * connectors, and once the app works the member goes on with the request.
 * Shows nothing when nothing is missing.
 */
function Offer({ app, reason, request, chat, onDone, asked = false }) {
  const { api, member, updateMember, onContinue } = chat;
  const data = useConnectorsState(api);
  const [dialog, setDialog] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [went, setWent] = useState(false);
  const allowed = usesConnectors(member?.permissions);
  const gap = data.loaded && !data.error ? connectorGap({ connectors: data.connectors, app, allowed }) : null;
  const item = installedConnector(data.connectors, app);

  // Asked for and now nothing is missing: the member picks the request up.
  const sent = useRef(false);
  useEffect(() => {
    if (!accepted || gap !== "" || sent.current) return;
    sent.current = true;
    setWent(true);
    onContinue?.(continueRequest(app, request), member.id);
  }, [accepted, gap, app, request, member?.id, onContinue]);

  if (went) return <p role="status" className="text-sm text-muted-foreground" data-testid="connector-offer-done">{app.name} is ready. {chat.purpose === "routine" ? `${member.name} can use it in this automation.` : `${member.name} is going on with your request.`}</p>;
  if (gap === null || (gap === "" && !accepted)) return null;
  const allow = () => { setAccepted(true); if (!allowed) updateMember({ permissions: withConnectors(member.permissions, true) }); };
  const fixable = gap === "fix" && item && !item.enabled && ["ready", "untested"].includes(item.health?.state);
  async function turnOn() {
    setBusy(true); setError("");
    try { data.patch(await api(connectorPath(item.id, "enable"), { method: "POST" })); allow(); }
    catch (failure) { setError(failure?.message || String(failure)); }
    finally { setBusy(false); }
  }
  const wants = app.asked ? `${app.asked} works through ${app.name}` : `${member.name} can ${app.what}`;
  const after = chat.purpose === "routine" ? (allowed ? "" : `${member.name} will be able to use your connectors.`)
    : allowed ? `${member.name} then goes on with this.` : `${member.name} will be able to use your connectors, and then goes on with this.`;
  const [title, detail, action, run] = gap === "allow"
    ? [`Let ${member.name} use ${app.name}?`, `${app.name} is connected, but ${member.name} can’t use your connectors yet. This lets them use all of them.`, "Allow", allow]
    : gap === "fix"
      ? [`${app.name} needs a look`, item.enabled ? item.health?.message || "It isn’t answering." : "It’s connected but switched off.", fixable ? "Turn on" : "Open Connectors", fixable ? turnOn : () => window.location.assign("/settings/connectors")]
      : [`Connect ${app.name}?`, `${reason || `${wants} once it’s connected.`} ${after}`.replace(/\s+/g, " "), "Connect", () => setDialog(true)];
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border/70 pt-3 text-sm" data-testid="connector-offer" data-app={app.id} data-gap={gap} role="group" aria-label={title}>
      <ConnectorLogo logo={{ "google-drive": "googledrive", "google-calendar": "googlecalendar", composio: "" }[app.id] ?? app.id} name={app.name} size={24} />
      <span className="min-w-48 flex-1"><span className="block font-medium">{title}</span><span className="block text-muted-foreground">{detail}</span>{error ? <span role="alert" className="block text-xs text-destructive">{error}</span> : null}</span>
      <span className="flex shrink-0 items-center gap-1">
        <Button type="button" size="sm" variant="outline" className="h-7" disabled={busy || dialog} onClick={run}>{dialog ? "Connecting…" : action}</Button>
        <Button type="button" size="sm" variant="ghost" className="h-7 text-muted-foreground" onClick={() => { if (!asked) declineOffer(window.localStorage, member.id, app.id); onDone?.(); }}>Not now</Button>
      </span>
      {dialog ? <ConnectApp api={api} app={app} data={data} onClose={() => setDialog(false)} onReady={allow} /> : null}
    </div>
  );
}

/**
 * An app someone tapped Connect on from their phone (ADR-0367): the sign-in
 * opens here, whatever is on screen. The bridge checks the app itself once
 * this closes, lets the member use it and sends it on.
 */
export function PhoneConnect({ api, offer, onDone }) {
  const data = useConnectorsState(api);
  const app = connectorApp(offer.app);
  const close = useCallback(async () => {
    await api("/api/mobile/offers/closed", { method: "POST", body: JSON.stringify({ cardID: offer.cardID }) }).catch(() => {});
    onDone();
  }, [api, offer.cardID, onDone]);
  return app ? <ConnectApp api={api} app={app} data={data} onClose={close} /> : null;
}

/** Under the conversation: the app the person's latest request needs, if any. */
export function ConnectorOffer({ messages, className }) {
  const chat = useContext(ConnectorChatContext);
  const [hidden, setHidden] = useState("");
  const latest = useMemo(() => [...(messages || [])].reverse().find((message) => message.role === "user" && message.body) || null, [messages]);
  const app = useMemo(() => connectorForRequest(latest?.body), [latest?.body]);
  // The member asked for it in its own reply: that card is enough.
  const inReply = useMemo(() => (messages || []).slice(-1)[0]?.role !== "user" && /```connect\b/.test((messages || []).slice(-1)[0]?.body || ""), [messages]);
  if (!chat?.member || !app || inReply || hidden === latest.id || offerDeclined(window.localStorage, chat.member.id, app.id)) return null;
  return <div className={className}><Offer key={`${latest.id}:${app.id}`} app={app} request={latest.body} chat={chat} onDone={() => setHidden(latest.id)} /></div>;
}

/** A member's own ```connect block: {"app":"gmail","reason":"…"} */
export function ConnectorRequest({ code }) {
  const chat = useContext(ConnectorChatContext);
  const [hidden, setHidden] = useState(false);
  const wanted = useMemo(() => { try { const data = JSON.parse(code); return { app: connectorApp(data.app), reason: typeof data.reason === "string" ? data.reason.trim().slice(0, 240) : "" }; } catch { return null; } }, [code]);
  if (!wanted?.app || hidden) return null;
  if (!chat?.member) return <p className="text-sm text-muted-foreground">{wanted.reason} Connect {wanted.app.name} in Settings › Connectors.</p>;
  return <Offer app={wanted.app} reason={wanted.reason} request={chat.request || ""} chat={chat} onDone={() => setHidden(true)} asked />;
}
