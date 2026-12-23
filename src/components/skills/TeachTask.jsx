// Teach a task (ADR-0351): do it once in a browser, check the steps, save a skill.
import { Fragment, useEffect, useRef, useState } from "react";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { inputName, pageLines, stepText } from "@/lib/teach-task";

const RECENT = 5;
// A reload can't end a recording, so the window remembers it and picks it up.
const KEPT = "autohandSquad.teaching";
const keptId = () => { try { return sessionStorage.getItem(KEPT) || ""; } catch { return ""; } };
const keep = (id) => { try { if (id) sessionStorage.setItem(KEPT, id); else sessionStorage.removeItem(KEPT); } catch { /* only a convenience */ } };

export function TeachTaskDialog({ api, memberName, onSaved, onTry, onClose }) {
  const [stage, setStage] = useState("start");
  const [browser, setBrowser] = useState(null);
  const [address, setAddress] = useState("");
  const [recording, setRecording] = useState(null);
  const [steps, setSteps] = useState([]);
  const [name, setName] = useState("");
  const [when, setWhen] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(null);
  const idRef = useRef("");
  const post = (action, body = {}) => api(`/api/teach/${action}`, { method: "POST", body: JSON.stringify({ id: idRef.current, ...body }) });

  useEffect(() => {
    api("/api/teach").then((data) => setBrowser(data?.browser || "")).catch(() => setBrowser(""));
    const left = keptId();
    if (left) api("/api/teach/status", { method: "POST", body: JSON.stringify({ id: left }) }).then((data) => {
      if (idRef.current) return;
      idRef.current = left;
      if (data.state === "review") review(data); else { setRecording(data); setStage("recording"); }
    }).catch(() => keep(""));
    // Leaving the page ends a recording; a saved one has no id here any more.
    return () => { if (idRef.current) { keep(""); void post("cancel").catch(() => {}); } };
  }, []);

  // Finishing is heard twice, from the button and from the poll. The second
  // must not undo what the person changed in between.
  const reviewing = useRef(false);
  function review(data) {
    if (reviewing.current) return;
    reviewing.current = true;
    setBusy(false);
    setRecording(data); setStage("review");
    setSteps(data.steps);
  }

  useEffect(() => {
    if (stage !== "recording") return undefined;
    let closed = false, timer;
    const look = async () => {
      try {
        const data = await post("status");
        if (closed) return;
        if (data.state === "review") { review(data); return; }
        setRecording(data);
      } catch (failure) {
        if (closed) return;
        if (failure?.status === 404) { idRef.current = ""; keep(""); setError(failure.message); setStage("start"); return; }
      }
      timer = setTimeout(look, 700);
    };
    timer = setTimeout(look, 400);
    return () => { closed = true; clearTimeout(timer); };
  }, [stage]);

  async function run(work) {
    setBusy(true); setError("");
    try { await work(); } catch (failure) { setError(failure?.message || "That did not work. Try again."); } finally { setBusy(false); }
  }
  const [running, setRunning] = useState(false);
  const start = (event, replace = false) => { event.preventDefault(); void run(async () => {
    const data = await post("start", { address, replace }).catch((failure) => { setRunning(failure?.code === "teach_running" || failure?.status === 409 && /already running/.test(failure.message)); throw failure; });
    setRunning(false); idRef.current = data.id; keep(data.id); setRecording(data); setStage("recording");
  }); };
  const finish = () => run(async () => review(await post("finish")));
  const save = (event) => { event.preventDefault(); void run(async () => {
    // Kept, so a second try after the member could not be updated only does that.
    const skill = saved || await post("save", { name, when, notes, keep: steps.map(({ id, ask }) => ({ id, ask })) });
    idRef.current = ""; keep(""); setSaved(skill);
    try { await onSaved(skill); } catch (failure) { throw new Error(`The skill is saved, but ${memberName} could not be given it: ${failure?.message || "try again"}`); }
    setStage("done");
  }); };
  // A slip of Escape must not throw a recording away.
  function leave() {
    if (busy) return;
    if (idRef.current && recording?.steps?.length && !discarding) { setDiscarding(true); return; }
    onClose();
  }
  const shown = recording?.steps || [];
  const pages = pageLines(steps);

  return (
    <Dialog open onOpenChange={(open) => { if (!open) leave(); }}>
      <DialogContent className="max-h-[88svh] overflow-y-auto sm:max-w-[560px]" data-testid="teach-dialog">
        <DialogHeader>
          <DialogTitle>{stage === "start" ? `Teach ${memberName} a task` : stage === "recording" ? "Do the task once" : stage === "review" ? "Check the steps" : `${memberName} can do this now`}</DialogTitle>
          <DialogDescription>
            {stage === "start" ? `Do it once in a browser window. Squad writes down the steps, you check them, and ${memberName} gets a new skill.`
              : stage === "recording" ? `Work in the ${recording?.browser || "browser"} window that opened. Close it, or choose Finish, when the task is done.`
                : stage === "review" ? `This is what ${memberName} will follow. Remove anything that was only this once.`
                  : `Ask for “${saved?.name}” in your own words, or type $${saved?.skill} in the chat. You can also schedule it as an automation.`}
          </DialogDescription>
        </DialogHeader>

        {stage === "start" ? (
          <form id="teach-form" onSubmit={start} className="space-y-4">
            <Field className="gap-1.5">
              <FieldLabel htmlFor="teach-address">Where does it start?</FieldLabel>
              <Input id="teach-address" value={address} onChange={(event) => setAddress(event.target.value)} placeholder="github.com" autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={busy} />
              <FieldDescription>Leave empty to start on a blank page.</FieldDescription>
            </Field>
            <p className="text-sm leading-6 text-muted-foreground">The window is new and empty, so you may have to sign in. Sign-ins, passwords and card numbers are not recorded, and the window’s data is deleted when it closes.</p>
            {browser === "" ? <p className="text-sm">Teaching a task needs Google Chrome, Microsoft Edge, Brave or Chromium on this computer.</p> : null}
          </form>
        ) : null}

        {stage === "recording" ? (
          <div className="text-sm" aria-live="polite">
            <p className="text-muted-foreground">{shown.length ? `${shown.length} ${shown.length === 1 ? "step" : "steps"} so far` : "Waiting for the first step…"}</p>
            <ol className="mt-2 space-y-1.5">
              {shown.slice(-RECENT).map((step, index) => <li key={step.id} className="flex gap-2.5"><span className="w-5 shrink-0 text-right tabular-nums text-muted-foreground">{Math.max(0, shown.length - RECENT) + index + 1}</span><span className="min-w-0 break-words">{stepText({ ...step, ask: false })}</span></li>)}
            </ol>
            {recording?.full ? <p className="mt-3">That is as many steps as one task can hold. Finish here and teach the rest separately.</p> : null}
          </div>
        ) : null}

        {stage === "review" ? (
          <form id="teach-form" onSubmit={save} className="space-y-5">
            {steps.length ? (
              <ol className="divide-y divide-border/60" data-testid="teach-steps">
                {steps.map((step, index) => (
                  <Fragment key={step.id}>
                  {pages[index] ? <li className="break-all pt-3 pb-1.5 text-xs text-muted-foreground">{pages[index]}</li> : null}
                  <li className="flex items-start gap-2.5 py-2 text-sm">
                    <span className="w-5 shrink-0 pt-0.5 text-right tabular-nums text-muted-foreground">{index + 1}</span>
                    <div className="min-w-0 flex-1 pt-0.5">
                      <p className="break-words">{stepText(step)}</p>
                      {step.kind === "type" && step.value && !step.hidden ? (
                        <div className="mt-1.5 flex items-center gap-2 text-xs text-muted-foreground">
                          <Switch id={`teach-${step.id}`} checked={step.ask} disabled={busy} aria-label={`${inputName(step)} changes each time`} onCheckedChange={(ask) => setSteps((items) => items.map((item) => item.id === step.id ? { ...item, ask } : item))} />
                          <label htmlFor={`teach-${step.id}`} className="min-w-0 break-words">{step.ask ? `Changes each time. You typed “${step.value}”, which is not saved.` : "The same every time"}</label>
                        </div>
                      ) : null}
                    </div>
                    <Button type="button" variant="ghost" size="icon" className="size-7 shrink-0 text-muted-foreground" disabled={busy || Boolean(saved)} aria-label={`Remove step ${index + 1}`} onClick={() => setSteps((items) => items.filter((item) => item.id !== step.id))}><X /></Button>
                  </li>
                  </Fragment>
                ))}
              </ol>
            ) : <p className="text-sm text-muted-foreground">{shown.length ? "Every step was removed." : "Nothing was recorded."} Cancel and teach it again.</p>}
            <Field className="gap-1.5">
              <FieldLabel htmlFor="teach-name">Name</FieldLabel>
              <Input id="teach-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Create a supplier invoice" maxLength={80} required disabled={busy} />
            </Field>
            <Field className="gap-1.5">
              <FieldLabel htmlFor="teach-when">When should {memberName} use it? <span className="font-normal text-muted-foreground">Optional</span></FieldLabel>
              <Input id="teach-when" value={when} onChange={(event) => setWhen(event.target.value)} placeholder="When I forward a bill" maxLength={300} disabled={busy} />
            </Field>
            <Field className="gap-1.5">
              <FieldLabel htmlFor="teach-notes">Anything the steps don’t show? <span className="font-normal text-muted-foreground">Optional</span></FieldLabel>
              <Textarea id="teach-notes" value={notes} onChange={(event) => setNotes(event.target.value)} rows={2} maxLength={2000} disabled={busy} />
            </Field>
            <p className="text-xs leading-5 text-muted-foreground">{memberName} needs a browser to do this, such as Computer Use or a browser connector. The skill tells {memberName} to ask before sending, paying or deleting anything.</p>
          </form>
        ) : null}

        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        {discarding ? (
          <DialogFooter className="items-center">
            <p className="mr-auto text-sm">Discard this recording?</p>
            <Button type="button" variant="ghost" onClick={() => setDiscarding(false)}>Keep it</Button>
            <Button type="button" variant="destructive" onClick={onClose}>Discard</Button>
          </DialogFooter>
        ) : (
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={leave} disabled={busy}>{saved ? "Close" : "Cancel"}</Button>
            {stage === "start" && running ? <Button type="button" variant="outline" disabled={busy} onClick={(event) => start(event, true)}>Discard it and start again</Button> : null}
            {stage === "start" && !running ? <Button type="submit" form="teach-form" disabled={busy || !browser}>{busy ? "Opening…" : "Start recording"}</Button> : null}
            {stage === "recording" ? <Button type="button" onClick={finish} disabled={busy}>{busy ? "Finishing…" : "Finish"}</Button> : null}
            {stage === "review" ? <Button type="submit" form="teach-form" disabled={busy || !steps.length || name.trim().length < 2}>{busy ? "Saving…" : saved ? "Try again" : "Save skill"}</Button> : null}
            {stage === "done" ? <Button type="button" onClick={() => { onTry(saved); onClose(); }}>Try it now</Button> : null}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
