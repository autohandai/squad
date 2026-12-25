import { useCallback, useEffect, useState } from "react";
import { Check, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { SettingsNotice } from "@/components/settings/SettingsNotice";

const SIGNALS = [["traces", "Traces"], ["metrics", "Metrics"], ["logs", "Logs"]];
const draftOf = (state) => ({ endpoint: state.endpoint || "", includeContent: state.includeContent, headers: state.headerNames.map((name) => ({ name, value: "", saved: true })) });

function signalLine(signal) {
  if (!signal.enabled) return "Off";
  if (signal.lastError) return signal.lastError;
  if (signal.lastSentAt) return `Last sent ${new Date(signal.lastSentAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  return signal.waiting ? "Sending soon" : "Nothing to send yet";
}

// ADR-0354: where agent telemetry goes. Saved header values are never sent
// back to the page, so a saved row shows its name and an empty value field.
export function TelemetrySettings({ api }) {
  const [state, setState] = useState(null);
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [tested, setTested] = useState(null);

  const load = useCallback(async () => { const next = await api("/api/telemetry"); setState(next); setDraft((current) => current || draftOf(next)); }, [api]);
  useEffect(() => { void load().catch((failure) => setError(failure.message)); }, [load]);

  if (!state || !draft) return error ? <SettingsNotice>{error}</SettingsNotice> : <p className="text-sm text-muted-foreground">Checking OpenTelemetry…</p>;

  const change = (patch) => { setDraft((current) => ({ ...current, ...patch })); setTested(null); };
  const body = (enabled) => JSON.stringify({ enabled, endpoint: draft.endpoint, includeContent: draft.includeContent, headers: draft.headers.map(({ name, value }) => ({ name, value })) });
  const changed = draft.endpoint !== state.endpoint || draft.includeContent !== state.includeContent || draft.headers.some((row) => row.value || !row.saved) || draft.headers.length !== state.headerNames.length;
  async function run(key, action) {
    setBusy(key); setError("");
    try { await action(); } catch (failure) { setError(failure.message || "That didn't work."); } finally { setBusy(""); }
  }
  const save = (enabled) => run("save", async () => { const next = await api("/api/telemetry", { method: "PUT", body: body(enabled) }); setState(next); setDraft(draftOf(next)); });
  const test = () => run("test", async () => { setTested(null); setTested(await api("/api/telemetry/test", { method: "POST", body: state.managed ? "{}" : body(state.enabled) })); });
  const setHeader = (index, patch) => change({ headers: draft.headers.map((row, at) => (at === index ? { ...row, ...patch, ...(patch.name !== undefined ? { saved: false } : {}) } : row)) });
  const row = "grid gap-2 py-4 sm:grid-cols-[220px_minmax(0,1fr)] sm:gap-6";
  const locked = state.managed || Boolean(busy);

  return (
    <div className="text-sm" data-testid="telemetry-settings">
      {state.problem ? <SettingsNotice>{state.problem}</SettingsNotice> : null}
      {state.managed ? <SettingsNotice tone="info" role="note">Set by environment variables on this computer, so it can't be changed here.</SettingsNotice> : null}
      <form className="divide-y divide-border/65 border-y border-border/65" onSubmit={(event) => { event.preventDefault(); void save(state.enabled); }}>
        <div className={row}>
          <label htmlFor="telemetry-enabled"><span className="block font-medium">Send agent telemetry</span><span className="block text-xs leading-5 text-muted-foreground">Every member's turns, on every engine.</span></label>
          <Switch id="telemetry-enabled" checked={state.enabled} disabled={locked || (!state.enabled && !draft.endpoint.trim())} onCheckedChange={(enabled) => void save(enabled)} />
        </div>
        <div className={row}>
          <label htmlFor="telemetry-endpoint"><span className="block font-medium">Collector address</span><span className="block text-xs leading-5 text-muted-foreground">OTLP over HTTP. Squad adds /v1/traces, /v1/metrics and /v1/logs.</span></label>
          <Input id="telemetry-endpoint" type="url" inputMode="url" spellCheck={false} placeholder="http://localhost:4318" value={draft.endpoint} disabled={locked} onChange={(event) => change({ endpoint: event.target.value })} />
        </div>
        {state.managed ? null : (
          <div className={row}>
            <div><span className="block font-medium">Headers</span><span className="block text-xs leading-5 text-muted-foreground">Keys your collector asks for. Saved values stay hidden.</span></div>
            <div className="space-y-2">
              {draft.headers.map((header, index) => (
                <div key={index} className="flex items-center gap-2">
                  <Input aria-label={`Header ${index + 1} name`} spellCheck={false} placeholder="Name" className="min-w-0 flex-1" value={header.name} disabled={locked} onChange={(event) => setHeader(index, { name: event.target.value })} />
                  <Input aria-label={`Header ${index + 1} value`} type="password" autoComplete="off" placeholder={header.saved ? "Saved" : "Value"} className="min-w-0 flex-1" value={header.value} disabled={locked} onChange={(event) => setHeader(index, { value: event.target.value })} />
                  <Button type="button" size="icon-sm" variant="ghost" aria-label={`Remove header ${header.name || index + 1}`} disabled={locked} onClick={() => change({ headers: draft.headers.filter((_, at) => at !== index) })}><X className="size-4" /></Button>
                </div>
              ))}
              <Button type="button" size="sm" variant="ghost" className="-ml-2" disabled={locked || draft.headers.length >= 10} onClick={() => change({ headers: [...draft.headers, { name: "", value: "", saved: false }] })}>Add header</Button>
            </div>
          </div>
        )}
        <div className={row}>
          <label htmlFor="telemetry-content"><span className="block font-medium">Include message text</span><span className="block text-xs leading-5 text-muted-foreground">Also sends replies, commands, file paths and tool output, which can hold private data.</span></label>
          <Switch id="telemetry-content" checked={draft.includeContent} disabled={locked} onCheckedChange={(includeContent) => change({ includeContent })} />
        </div>
        <div className="flex flex-wrap items-center gap-2 py-4">
          {state.managed ? null : <Button type="submit" size="sm" disabled={locked || !changed}>{busy === "save" ? "Saving…" : "Save"}</Button>}
          <Button type="button" size="sm" variant="outline" disabled={Boolean(busy) || !draft.endpoint.trim()} onClick={() => void test()}>{busy === "test" ? "Sending…" : "Send a test"}</Button>
          {tested ? <p className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground" role="status">{SIGNALS.map(([id, label]) => <span key={id} className="inline-flex items-center gap-1">{tested[id].state === "ok" ? <Check className="size-3 text-foreground" aria-hidden="true" /> : null}{label}: {tested[id].state === "ok" ? "received" : tested[id].state === "off" ? "off" : tested[id].error}</span>)}</p> : null}
        </div>
      </form>
      {error ? <SettingsNotice>{error}</SettingsNotice> : null}
      {state.enabled ? (
        <dl className="mt-6 space-y-1.5 text-xs">
          {SIGNALS.map(([id, label]) => <div key={id} className="grid grid-cols-[72px_minmax(0,1fr)] gap-3"><dt>{label}</dt><dd className="text-muted-foreground [overflow-wrap:anywhere]">{signalLine(state.signals[id])}{state.signals[id].dropped ? ` · ${state.signals[id].dropped} not delivered` : ""}</dd></div>)}
        </dl>
      ) : null}
      <p className="mt-6 max-w-2xl text-xs leading-5 text-muted-foreground">Without message text, Squad sends member names, engine, model, tool names, times, token counts and errors by type. Your own logs on this computer always keep everything.</p>
    </div>
  );
}
