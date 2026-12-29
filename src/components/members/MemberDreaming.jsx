import { useCallback, useEffect, useState } from "react";
import { Eye, MessageSquareQuote, Moon, PlusCircle, ShieldCheck } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { DEFAULT_DREAMING, minutesLabel, normalizeDreamSettings } from "@/lib/dreaming";

// Dreaming (ADR-0293): what a member did when it tidied its own memory
// between chats. Read-only, like the screenshot the owner shared: the page
// explains the behaviour, holds the one setting, and lists each run as a
// diff (green added, red taken out). To change a memory, tell the member.

const REFRESH_MS = 20_000;
const TRIGGERS = { idle: "after a quiet spell", turn: "after a turn", full: "memory nearly full", manual: "asked" };
const MODE_LABELS = { off: "Off", turn: "After every turn", idle: "When idle" };

/** Off / after every turn / when idle for N minutes. `inherit` adds the squad default as a choice. */
export function DreamingChoice({ value, onChange, disabled = false, inherit = null, id = "dreaming-mode" }) {
  const settings = normalizeDreamSettings(value || inherit || DEFAULT_DREAMING);
  const selected = inherit && !value ? "default" : settings.mode;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select value={selected} disabled={disabled} onValueChange={(mode) => onChange(mode === "default" ? null : normalizeDreamSettings({ ...settings, mode }))}>
        <SelectTrigger id={id} aria-label="When to dream" className="h-8 w-auto min-w-56 text-sm"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {inherit ? <SelectItem value="default">{`Squad default (${describeDreaming(inherit).toLowerCase()})`}</SelectItem> : null}
            {Object.entries(MODE_LABELS).map(([mode, label]) => <SelectItem key={mode} value={mode}>{label}</SelectItem>)}
          </SelectGroup>
        </SelectContent>
      </Select>
      {selected === "idle" ? (
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          for
          <Input type="number" min={1} max={1440} value={settings.idleMinutes} disabled={disabled} aria-label="Quiet minutes before dreaming" className="h-8 w-20 text-sm"
            onChange={(event) => onChange(normalizeDreamSettings({ ...settings, idleMinutes: event.target.value }))} />
          {settings.idleMinutes === 1 ? "minute" : "minutes"}
        </label>
      ) : null}
    </div>
  );
}

export function describeDreaming(value) {
  const settings = normalizeDreamSettings(value);
  return settings.mode === "idle" ? `When idle for ${minutesLabel(settings.idleMinutes)}` : MODE_LABELS[settings.mode];
}

/** What sharing does, said plainly wherever the switch is. */
export function dreamSharingText(name = "") {
  const who = name || "A member";
  return `Your other members on this computer can look up the lines ${name ? `${name}’s` : "a member’s"} dreams add, in your words, and the note lines they write. They can’t change them. They can only look them up when you message them from the app on this computer. Other members may run on a different engine or provider, which then sees what they look up. Squad can’t stop a member repeating something it has read, in a reply, a channel or a message elsewhere. ${who}’s other memories, the record and what was not saved stay private. Turning this off withdraws them at once.`;
}

function Explainer({ name, idleMinutes }) {
  const rows = [
    [Moon, "Tidying between chats", `After ${minutesLabel(idleMinutes, "quiet")} (or after every turn, if you choose), or once memory is nearly full, ${name} reads what you typed since its last tidy and updates its own memory.`],
    [PlusCircle, "Adds and takes out", "Green lines are memories it added. Red lines are ones it took out because they went out of date or moved into a note. It can also add a line to a note."],
    [MessageSquareQuote, "Only your words", `What it adds quotes something you typed yourself in the app on this computer, in a direct chat, a channel or a group; messages from Telegram, pasted text, ${name}’s replies and other members don’t count. It never rewrites what you wrote, except to put a date that has passed into the past tense. Before memory fills up it moves detail, word for word, into notes by topic, keeping one line per topic that points to its note.`],
    [ShieldCheck, "Kept apart", `It runs in its own session on ${name}’s engine, away from your chat and without tools. Fixed checks in Squad decide what it may save; anything else is listed as not saved.`],
    [Eye, "A record", `This page shows what it did, and Undo takes a dream back. To change a memory, tell ${name}.`],
  ];
  return (
    <div className="divide-y divide-border/70">
      {rows.map(([icon, title, body]) => { const Icon = icon; return (
        <div key={title} className="flex gap-3 py-3">
          <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <div className="min-w-0">
            <p className="text-sm font-medium">{title}</p>
            <p className="mt-0.5 text-sm leading-6 text-muted-foreground">{body}</p>
          </div>
        </div>
      ); })}
    </div>
  );
}

function DiffLine({ sign, text, detail = "" }) {
  return (
    <p className={cn("rounded-sm px-2 py-1 text-sm leading-6", sign === "+" ? "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300" : "bg-rose-500/10 text-rose-800 dark:text-rose-300")}>
      <span aria-hidden="true" className="mr-2 select-none">{sign}</span>
      <span className="sr-only">{sign === "+" ? "Added: " : "Taken out: "}</span>
      {text}
      {detail ? <span className="ml-2 text-xs opacity-70">{detail}</span> : null}
    </p>
  );
}

export function DreamRun({ run, formatTime, name = "", onUndo, busy = false }) {
  const [showRejected, setShowRejected] = useState(false);
  const meta = [formatTime(run.at), TRIGGERS[run.trigger] || run.trigger, run.messages ? `read ${run.messages} message${run.messages === 1 ? "" : "s"}` : "", run.engine ? run.engine[0].toUpperCase() + run.engine.slice(1) : ""].filter(Boolean).join(" · ");
  const outcome = run.status === "failed" ? "Could not tidy" : run.status === "tidied" ? "Tidied" : "Nothing to change";
  const title = name ? `${name} · ${outcome}` : outcome;
  return (
    <article className="grid gap-1.5 py-4" data-testid="dream-run">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h4 className={cn("text-sm font-medium", run.status === "failed" && "text-destructive")}>{title}</h4>
        <span className="text-xs text-muted-foreground">{meta}</span>
        {run.undone ? <span className="ml-auto text-xs text-muted-foreground">Undone</span> : run.canUndo && onUndo ? <Button variant="ghost" size="sm" className="ml-auto h-7 text-xs" disabled={busy} aria-label={`Undo this dream${name ? ` of ${name}’s` : ""}`} onClick={onUndo}>Undo</Button> : null}
      </div>
      {run.status === "failed" ? <p className="text-sm text-destructive">{run.error || "The engine did not answer."} What you typed is read again next time.</p> : null}
      {run.changed?.map((item, index) => (
        <div key={`c${index}`} className="grid gap-0.5"><DiffLine sign="−" text={item.from} /><DiffLine sign="+" text={item.to} detail="past tense" /></div>
      ))}
      {run.removed?.map((item, index) => <DiffLine key={`r${index}`} sign="−" text={item.text} detail={item.reason} />)}
      {run.added?.map((item, index) => <DiffLine key={`a${index}`} sign="+" text={item.text} detail={item.channelName ? `from ${item.channelName}` : ""} />)}
      {run.noted?.map((item, index) => <DiffLine key={`n${index}`} sign="+" text={item.text} detail={`note “${item.topic}”`} />)}
      {run.rejected?.length ? (
        <div className="text-xs text-muted-foreground">
          <button type="button" className="underline-offset-4 hover:underline" aria-expanded={showRejected} onClick={() => setShowRejected((value) => !value)}>
            {`${run.rejected.length} not saved by Squad’s checks`}
          </button>
          {showRejected ? (
            <ul className="mt-1 grid gap-0.5">
              {run.rejected.map((item, index) => <li key={index}><span className="text-foreground">{item.text || "(empty)"}</span>{` · ${item.reason}`}</li>)}
            </ul>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

const ENGINE_NAMES = { claude: "Claude Code", codex: "Codex", autohand: "Autohand" };
const engineName = (message) => [ENGINE_NAMES[message.engine] || message.engine, message.model, message.provider].filter(Boolean).join(", ");
const PART_LABELS = [["lines", "Dream lines"], ["links", "Links between them"], ["topics", "Note topics"]];

/** Dream dialogs (ADR-0304): what this member brings, and every conversation it had, read-only. */
function DreamDialogs({ agent, api, formatTime, names }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try { setData(await api("/api/memory/dialogs")); setError(""); } catch (failure) { setError(failure?.message || "Dialogs could not be loaded."); }
  }, [api]);
  useEffect(() => { void load(); }, [load]);
  async function send(path, method, body) {
    try { await api(path, { method, body: JSON.stringify(body) }); await load(); } catch (failure) { setError(failure?.message || "That was not saved."); }
  }
  if (!data) return error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null;
  const parts = { lines: true, links: true, topics: false, ...data.parts?.[agent.id] };
  const dialogs = data.dialogs.filter((dialog) => dialog.members.includes(agent.id));
  const waiting = data.proposals.filter((item) => item.status === "waiting" && dialogs.some((dialog) => dialog.id === item.dialogId));
  const nameOf = (dialog, id) => dialog.names?.[id] || names[id] || id;
  return (
    <section className="grid gap-2" aria-labelledby="dreaming-dialogs">
      <h3 id="dreaming-dialogs" className="text-sm font-semibold">Dialogs with other members</h3>
      <p className="max-w-2xl text-sm leading-6 text-muted-foreground">
        {data.settings.enabled
          ? `After a dream, ${agent.name} may talk about it with one other member: a question and an answer each way. It brings only what you choose below, and only while Share dreams with other members is on for it: those lines come from what you typed to ${agent.name} in direct chats. Each dialog is three model calls on your accounts, at most ${data.settings.cap} dialogs a day for the whole squad (${data.usage.exchanges} today, ${data.usage.calls} calls). Nothing said is remembered; a link either suggests waits for you.`
          : "Members don’t talk about their dreams. Turn dialogs on in Settings › Memory; each one is paid model calls on your accounts, and only members with Share dreams with other members on take part."}
      </p>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm" role="group" aria-label={`What ${agent.name} brings`}>
        <span className="text-muted-foreground">{agent.name} brings:</span>
        {PART_LABELS.map(([key, label]) => (
          <label key={key} className="flex items-center gap-2">
            <Checkbox checked={parts[key] === true} onCheckedChange={(checked) => send(`/api/memory/dialogs/parts/${encodeURIComponent(agent.id)}`, "PUT", { ...parts, [key]: checked === true })} aria-label={label} />
            {label}
          </label>
        ))}
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {waiting.map((item) => (
        <div key={item.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-y border-border/70 py-2.5 text-sm" data-testid="dialog-proposal">
          <span className="min-w-0 flex-1">{`Suggested link: “${item.fromText || "a line"}” ${item.relation} “${item.toText || "a line"}”`}</span>
          <Button type="button" variant="ghost" size="sm" onClick={() => send(`/api/memory/dialogs/proposals/${encodeURIComponent(item.id)}`, "POST", { decision: "accept" })}>Accept</Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => send(`/api/memory/dialogs/proposals/${encodeURIComponent(item.id)}`, "POST", { decision: "reject" })}>Reject</Button>
        </div>
      ))}
      {dialogs.length ? (
        <div className="divide-y divide-border/70 border-y border-border/70">
          {dialogs.map((dialog) => {
            const brought = dialog.members.map((id) => `${nameOf(dialog, id)}: ${dialog.parts?.[id]?.lines?.length || 0} lines, ${dialog.parts?.[id]?.links?.length || 0} links${dialog.parts?.[id]?.topics?.length ? `, topics ${dialog.parts[id].topics.join(", ")}` : ""}`).join(" · ");
            const readers = [...new Set(dialog.messages.map((message) => `${nameOf(dialog, message.from)} on ${engineName(message)}`))].join("; ");
            return (
              <article key={dialog.id} className="grid gap-1.5 py-4" data-testid="dream-dialog">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <h4 className={cn("text-sm font-medium", dialog.status === "failed" && "text-destructive")}>{dialog.members.map((id) => nameOf(dialog, id)).join(" and ")}</h4>
                  <span className="text-xs text-muted-foreground">{[formatTime(dialog.at), `${dialog.messages.length} calls`, dialog.status === "withdrawn" ? "withdrawn" : dialog.status === "failed" ? "stopped" : ""].filter(Boolean).join(" · ")}</span>
                </div>
                {dialog.status === "withdrawn" ? <p className="text-sm text-muted-foreground">Withdrawn: something it brought is no longer shared, so its text was deleted. What the engines received can’t be recalled.</p> : dialog.messages.map((message, index) => (
                  <p key={index} className="text-sm leading-6"><span className="font-medium">{nameOf(dialog, message.from)}:</span> {message.text || <span className="text-muted-foreground">{message.refused ? `(not kept: ${message.refused})` : "(nothing)"}</span>}</p>
                ))}
                {dialog.status === "failed" ? <p className="text-sm text-destructive">{dialog.error || "An engine did not answer."}</p> : null}
                <p className="text-xs text-muted-foreground">{`Brought: ${brought}.`}</p>
                <p className="text-xs text-muted-foreground">{`Read by: ${readers || "nobody yet"}. Those engines’ providers received what was brought.`}</p>
              </article>
            );
          })}
        </div>
      ) : <p className="text-sm text-muted-foreground">{`${agent.name} hasn’t talked to another member about its dreams yet.`}</p>}
    </section>
  );
}

export function MemberDreaming({ agent, api, formatTime = (at) => at }) {
  const [record, setRecord] = useState(null);
  const [squad, setSquad] = useState(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const base = `/api/memory/dreams/${encodeURIComponent(agent.id)}`;

  const load = useCallback(async () => {
    try {
      const [value, settings] = await Promise.all([api(base), api("/api/memory/settings")]);
      setRecord(value); setSquad(normalizeDreamSettings(settings?.dreaming)); setError("");
    } catch (failure) { setError(failure?.message || "The Dreaming record could not be loaded."); }
  }, [api, base]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  async function choose(settings) {
    setSaving(true);
    try { await api(`${base}/settings`, { method: "PATCH", body: JSON.stringify({ settings }) }); await load(); }
    catch (failure) { setError(failure?.message || "The setting was not saved."); }
    finally { setSaving(false); }
  }

  const [note, setNote] = useState("");
  async function act(path) {
    setSaving(true); setNote("");
    try { const result = await api(path, { method: "POST", body: "{}" }); if (result?.reason) setNote(result.reason); await load(); }
    catch (failure) { setNote(failure?.message || "That did not work."); }
    finally { setSaving(false); }
  }

  async function chooseShare(share) {
    setSaving(true);
    try { await api(`${base}/settings`, { method: "PATCH", body: JSON.stringify({ share }) }); await load(); }
    catch (failure) { setError(failure?.message || "The sharing choice was not saved."); }
    finally { setSaving(false); }
  }

  const settings = record?.settings || squad || DEFAULT_DREAMING;
  const runs = record?.runs || [];
  const notes = Object.entries(record?.notes || {});
  return (
    <div className="grid gap-8">
      <Explainer name={agent.name} idleMinutes={settings.idleMinutes} />

      <section className="grid gap-2" aria-labelledby="dreaming-when">
        <h3 id="dreaming-when" className="text-sm font-semibold">When {agent.name} dreams</h3>
        <DreamingChoice value={record?.own || null} inherit={squad || DEFAULT_DREAMING} disabled={!record || saving} onChange={choose} id={`dreaming-${agent.id}`} />
        <div className="flex items-center gap-3"><Button variant="outline" size="sm" disabled={!record || saving || record.running} onClick={() => void act(`${base}/run`)}>{record?.running ? "Tidying…" : "Tidy now"}</Button>{note ? <span role="status" className="text-sm text-muted-foreground">{note}</span> : null}</div>
        <p className="text-xs text-muted-foreground">
          {settings.mode === "off" ? `${agent.name} does not tidy its memory.` : record?.running ? `${agent.name} is tidying its memory now.` : record?.checkpoint ? `Last read what you typed ${formatTime(record.checkpoint)}.` : "It has not tidied its memory yet."}
        </p>
        {settings.mode !== "off" && !record?.running && record?.failures ? (
          // Why it isn't tidying, and when it will try again (ADR-0293).
          <p className="text-sm text-destructive" data-testid="dreaming-last-failure">
            {`Last tidy failed: ${String(record.failures.reason || "the engine did not answer").replace(/[.\s]+$/, "")}. `}
            <span className="text-muted-foreground">{record.failures.count >= 3 ? `${agent.name} will try again when you send it a message or change its engine.` : `It will try again in ${record.failures.count === 1 ? "an hour" : "four hours"}, or sooner when you send it a message.`}</span>
          </p>
        ) : null}
      </section>

      <section className="grid gap-2" aria-labelledby="dreaming-share">
        <label className="flex items-start justify-between gap-6">
          <span>
            <span id="dreaming-share" className="block text-sm font-semibold">Share dreams with other members</span>
            <span className="mt-1 block max-w-2xl text-sm leading-6 text-muted-foreground">{dreamSharingText(agent.name)}</span>
          </span>
          <Switch aria-label="Share dreams with other members" checked={record?.share === true} disabled={!record || saving} onCheckedChange={chooseShare} className="mt-0.5 shrink-0" />
        </label>
        {record && typeof record.ownShare === "boolean" ? <Button variant="link" size="sm" className="h-auto justify-self-start p-0 text-xs text-muted-foreground" disabled={saving} onClick={() => chooseShare(null)}>Use the squad default</Button> : record ? <p className="text-xs text-muted-foreground">Following the squad default.</p> : null}
      </section>

      <DreamDialogs agent={agent} api={api} formatTime={formatTime} names={{}} />

      <section className="grid gap-1" aria-labelledby="dreaming-record">
        <h3 id="dreaming-record" className="text-sm font-semibold">Record{runs.length ? <span className="ml-2 font-normal text-muted-foreground">{runs.length}</span> : null}</h3>
        {error ? <p role="alert" className="text-sm text-destructive">{error} <Button variant="link" size="sm" className="h-auto p-0" onClick={() => void load()}>Retry</Button></p> : null}
        {!record && !error ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
        {record && !runs.length ? <p className="text-sm text-muted-foreground">{`Nothing yet. Each time ${agent.name} tidies its memory, what it changed appears here.`}</p> : null}
        {runs.length ? <div className="divide-y divide-border/70 border-y border-border/70">{runs.map((run) => <DreamRun key={run.id} run={run} formatTime={formatTime} busy={saving} onUndo={() => void act(`${base}/runs/${encodeURIComponent(run.id)}/undo`)} />)}</div> : null}
      </section>

      {notes.length ? (
        <section className="grid gap-2" aria-labelledby="dreaming-notes">
          <h3 id="dreaming-notes" className="text-sm font-semibold">Notes</h3>
          <div className="divide-y divide-border/70 border-y border-border/70">
            {notes.map(([topic, lines]) => (
              <details key={topic} className="py-2.5 text-sm">
                <summary className="cursor-pointer"><span className="font-medium">{topic}</span><span className="ml-2 text-xs text-muted-foreground">{`${lines.length} line${lines.length === 1 ? "" : "s"}`}</span></summary>
                <ul className="mt-2 grid gap-1 text-muted-foreground">{lines.map((line, index) => <li key={index}>{line.text}</li>)}</ul>
              </details>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
