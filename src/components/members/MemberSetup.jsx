import { useContext, useEffect, useRef, useState } from "react";

import { ConnectApp, ConnectorChatContext } from "@/components/chat/ConnectorOffer";
import { useConnectorsState } from "@/components/settings/connectors/use-connectors";
import { Button } from "@/components/ui/button";
import { DefaultWorkspaceConsent } from "@/components/chat/DefaultWorkspaceConsent";
import { connectorGap } from "@/lib/connector-intent";
import { accessChange, appForRole, savedAnswers, saveAnswers, setupAnswers, setupAsks, setupQuestions } from "@/lib/member-setup";
import { usesConnectors, withConnectors } from "@/lib/permission-policy";
import { cn } from "@/lib/utils";

const says = "text-[15px] leading-7 text-foreground motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-300";

/**
 * A new member getting set up by talking (ADR-0365), before the person's first
 * message: what it says it lacks, the person's answer, what came of it, and
 * last what it could start with. Shows nothing when nothing is missing and
 * nothing was asked: then `children`. Typing a message instead ends it. An
 * answer is remembered; the exchange itself isn't replayed in the next chat.
 */
export function MemberSetup({ agent, needsFolder = false, fresh = true, defaultFolder, onFolder, onBrowse, suggestions = [], onPrompt, className, children = null }) {
  const chat = useContext(ConnectorChatContext);
  return chat?.member && chat.updateMember ? <Setup key={agent.id} {...{ agent, needsFolder, fresh, defaultFolder, onFolder, onBrowse, suggestions, onPrompt, className, children, chat }} /> : children;
}

function Setup({ agent, needsFolder, fresh, defaultFolder, onFolder, onBrowse, suggestions, onPrompt, className, children, chat }) {
  const { api, updateMember } = chat;
  const data = useConnectorsState(api);
  const [before] = useState(() => savedAnswers(window.localStorage, agent.id));
  const [answers, setAnswers] = useState({});
  const [asked, setAsked] = useState({});
  const [found, setFound] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [connecting, setConnecting] = useState(false);
  const options = useRef(null), answered = useRef(false);
  const app = appForRole(agent);
  const gap = app && data.loaded && !data.error ? connectorGap({ connectors: data.connectors, app, allowed: usesConnectors(agent.permissions) }) : null;
  const question = setupQuestions(agent, { answers: { ...before, ...answers }, gap, needsFolder, fresh })[0] || "";
  const spoken = Object.keys(answers).length > 0;

  // The folder's own facts, once the member may read it.
  useEffect(() => {
    if (!spoken || answers.access === "answer" || !agent.workspace) return undefined;
    let live = true;
    api("/api/workspaces/profile", { method: "POST", body: JSON.stringify({ path: agent.workspace }) }).then((profile) => { if (live) setFound(profile ? { ...profile, path: agent.workspace } : null); }, () => {});
    return () => { live = false; };
  }, [api, agent.workspace, spoken, answers.access]);

  // The button pressed is gone; the keyboard goes on from the next ones.
  useEffect(() => {
    if (busy || !answered.current) return;
    answered.current = false;
    options.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [question, busy]);

  async function answer(patch, work) {
    if (busy) return;
    const put = setupAsks(question, agent);
    setBusy(true); setError("");
    try {
      const result = await work?.();
      if (result?.error) throw new Error(result.error);
      answered.current = true;
      setAsked((current) => ({ ...current, [question]: put }));
      setAnswers((current) => { const next = { ...current, ...patch }; saveAnswers(window.localStorage, agent.id, { ...before, ...next }); return next; });
    } catch (failure) { setError(failure?.message || String(failure)); }
    finally { setBusy(false); }
  }
  const work = (mode) => answer({ access: mode }, () => updateMember(accessChange(agent, mode)));
  const folder = (path) => answer({ folder: path }, () => onFolder(path));
  const useApp = () => answer({ app: "connected" }, () => usesConnectors(agent.permissions) ? undefined : updateMember({ permissions: withConnectors(agent.permissions, true) }));

  if (!question && !spoken) return children;
  const option = (label, run, variant = "outline") => <Button key={label} type="button" size="sm" variant={variant} className={cn("h-8 max-w-full", variant === "ghost" && "text-muted-foreground")} disabled={busy || connecting} onClick={run}><span className="truncate">{label}</span></Button>;
  return (
    <section className={cn("flex flex-col gap-3", className)} aria-label={`Set up ${agent.name}`} data-testid="member-setup" data-question={question || "start"}>
      <div className="flex flex-col gap-3" role="log" aria-live="polite">
        {setupAnswers(agent, answers, { folder: found, asked }).map(([put, you, member]) => (
          <div key={you} className="flex flex-col gap-3">
            <p className="text-[15px] leading-7">{put}</p>
            <p className="max-w-[85%] self-end rounded-2xl bg-muted px-4 py-2 text-sm"><span className="sr-only">You: </span>{you}</p>
            <p className={says}>{member}</p>
          </div>
        ))}
        <p className={says}>{question ? setupAsks(question, agent) : "That's all I need. Here is what I could start with:"}</p>
      </div>
      <div ref={options} className="flex flex-wrap gap-2">
        {question === "access" ? [option("Work, but ask me first", () => work("interactive")), option("Act on your own", () => work("unrestricted")), option("Just answer questions", () => answer({ access: "answer" }), "ghost")] : null}
        {question === "folder" ? <DefaultWorkspaceConsent api={api} setup={defaultFolder} onChoose={folder} onBrowse={onBrowse} className="text-sm" /> : null}
        {question === "app" ? [option(gap === "allow" ? `Use ${app.name}` : `Connect ${app.name}`, gap === "allow" ? useApp : () => setConnecting(true)), option("Not now", () => answer({ app: "no" }), "ghost")] : null}
      </div>
      {!question ? (
        <div className="divide-y divide-border/70 border-y border-border/70">
          {suggestions.map((suggestion) => <button key={suggestion} type="button" className="w-full py-3 text-left text-sm leading-5 text-foreground/90 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40" onClick={() => onPrompt(suggestion)}>{suggestion}</button>)}
        </div>
      ) : null}
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
      {connecting ? <ConnectApp api={api} app={app} data={data} onClose={() => setConnecting(false)} onReady={useApp} /> : null}
    </section>
  );
}
