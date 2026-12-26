import { useCallback, useEffect, useState } from "react";
import { Cpu, Info, MoreHorizontal, Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { EffortSlider } from "@/components/chat/EffortSlider";
import { HarnessModelSelect } from "./HarnessModelSelect";
import { EngineModelEffort } from "./EngineModelEffort";
import { assignmentLabel, effortLevelsFor, fetchHarnesses, harnessLabel, readinessFor } from "@/lib/harness";
import { memberModelSecurity } from "@/lib/model-security";
import { engineChoices, engineChoiceValue, MAX_FALLBACKS, normalizeModelRouting, primaryRoute, routeKey } from "@/lib/model-routing";

// Why a route is cooling down, in the words of the router's failure kinds
// (server/harness/fallback-router.mjs routingFailure).
const REASONS = {
  quota: { short: "Usage limit reached", phrase: "has reached its usage limit" },
  "sign-in": { short: "Needs sign-in", phrase: "needs sign-in" },
  overload: { short: "Overloaded", phrase: "is overloaded" },
  startup: { short: "Could not start", phrase: "could not start" },
  timeout: { short: "Did not respond", phrase: "did not respond" },
  runtime: { short: "Kept failing", phrase: "kept failing" },
};
const reasonOf = (route) => REASONS[route?.reason] || { short: "Unavailable", phrase: "can't answer" };
const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const modelName = (harness) => harness.model || "Default";

/**
 * Fallback engines for one member, in the shape people know from Codync:
 * a live line saying which engine is answering (with Switch back), compact
 * numbered rows with an In use badge and a … menu, a + to add, and the long
 * explanation behind an info button. Structural changes save immediately;
 * a row's engine/model/effort save when its editor is closed with Done. A
 * failed save keeps the edit and offers Retry (ADR-0222).
 */
export function MemberFallbacks(props) {
  // Model Security: none of these may answer, so there is nothing to set
  // until it is off. The list stays saved, and readable unless the person
  // chose to hide the pickers in chat (ADR-0299).
  const rule = memberModelSecurity(props.agent);
  return rule ? <HeldFallbacks {...props} rule={rule} /> : <EditableFallbacks {...props} />;
}

function HeldFallbacks({ agent, compact = false, rule }) {
  const rows = normalizeModelRouting(agent.modelRouting).fallbacks;
  if (compact && (rule.hidePicker || !rows.length)) return null;
  return (
    <section className={compact ? "mt-3 grid gap-1 border-t border-border/70 pt-3" : "grid gap-5 border-t border-border/70 pt-7 lg:grid-cols-[220px_minmax(0,1fr)]"} aria-label="Fallbacks" data-testid="held-fallbacks">
      <h2 className={compact ? "text-xs font-medium" : "text-sm font-medium"}>Fallbacks</h2>
      <div className="grid gap-1">
        {rows.length ? <p className={compact ? "text-xs" : "text-sm"}>{rows.map((row) => `${harnessLabel(row.harness.id)}${row.harness.model ? ` · ${row.harness.model}` : ""}`).join(", ")}</p> : null}
        <p className={compact ? "text-xs text-muted-foreground" : "text-sm text-muted-foreground"}>{rows.length ? "Kept, but not used while Model Security is on. If the held model can't answer, the message fails and says why." : "None can be added while Model Security is on."}</p>
      </div>
    </section>
  );
}

function EditableFallbacks({ agent, api, providerSettings, updateAgent, compact = false, onChanged }) {
  const saved = normalizeModelRouting(agent.modelRouting);
  const savedKey = JSON.stringify(saved);
  const [draft, setDraft] = useState(saved);
  const [harnesses, setHarnesses] = useState([]);
  const [health, setHealth] = useState({});
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [editing, setEditing] = useState(null);
  const [now, setNow] = useState(() => Date.now());
  const name = agent.name || "This member";

  useEffect(() => { setDraft(JSON.parse(savedKey)); setError(""); }, [agent.id, savedKey]);

  const loadHealth = useCallback(async () => {
    const state = await api(`/api/members/${encodeURIComponent(agent.id)}/model-routing`);
    setHealth(state.health || {}); setNow(Date.now());
  }, [api, agent.id]);
  useEffect(() => {
    let active = true; setLoaded(false);
    Promise.all([fetchHarnesses(api), api(`/api/members/${encodeURIComponent(agent.id)}/model-routing`)])
      .then(([engines, state]) => { if (active) { setHarnesses(engines); setHealth(state.health || {}); setNow(Date.now()); } })
      .catch((problem) => { if (active) setError(problem.message); })
      .finally(() => { if (active) setLoaded(true); });
    return () => { active = false; };
  }, [api, agent.id]);
  // Keep "In use" current: a cooled-down primary takes over again on its own.
  useEffect(() => {
    const refresh = () => { void loadHealth().catch(() => {}); };
    const timer = setInterval(refresh, 30_000);
    window.addEventListener("focus", refresh);
    return () => { clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [loadHealth]);

  const connected = engineChoices(harnesses);
  const primaryChoice = engineChoiceValue(agent.harness?.id ? agent.harness : { id: "" });
  const usedBy = (choice, except = -1) => draft.fallbacks.some((row, i) => i !== except && engineChoiceValue(row.harness) === choice.value);
  // A new row on this engine or account, on the model that engine starts with.
  const rowFor = ({ id, account, engine }) => {
    const listed = Array.isArray(engine?.models) ? engine.models.map((item) => (typeof item === "string" ? item : item?.id)).filter(Boolean) : [];
    return { harness: { id, model: engine?.defaults?.model || listed[0] || "", effort: engine?.defaults?.effort || "", ...(account ? { account } : {}) }, ...(id === "autohand" ? { provider: providerSettings?.defaultProvider || "autohandai" } : {}) };
  };
  const providers = Object.values(providerSettings?.providers || {}).filter((item) => item.enabled && (item.apiKeyConfigured || item.accountReady || !item.requiresApiKey));
  const dirty = JSON.stringify(draft) !== savedKey;

  const primary = primaryRoute({ agent });
  const primaryLabel = assignmentLabel(primary.harness, harnesses);
  const blocked = (route) => { const entry = health[routeKey(route)]; return entry && Number(entry.blockedUntil) > now ? entry : null; };
  const ready = (route) => { const engine = readinessFor(harnesses, route.harness.id, route.harness.account); return !engine || engine.status === "ready"; };
  const primaryBlocked = blocked(primary);
  // -1 = the primary is answering; n = fallback n; null = nothing can answer.
  const savedRows = saved.fallbacks;
  const inUse = !primaryBlocked ? -1 : (() => { const index = savedRows.findIndex((row) => !blocked(row) && ready(row)); return index >= 0 ? index : null; })();

  async function persist(next, { closeEditor = false } = {}) {
    setDraft(next); setError(""); setSaving(true);
    try {
      const normalized = normalizeModelRouting(next, { strict: true });
      const result = await updateAgent(agent.id, { modelRouting: normalized, updatedAt: new Date().toISOString() });
      if (result?.error) throw new Error(result.error);
      setDraft(normalized);
      if (closeEditor) setEditing(null);
      onChanged?.();
    } catch (problem) { setError(problem.message); } finally { setSaving(false); }
  }
  const patch = (index, update) => setDraft((current) => ({ ...current, fallbacks: current.fallbacks.map((row, i) => (i === index ? { ...row, ...update } : row)) }));
  function add() {
    const choice = connected.find((item) => item.value !== primaryChoice && !usedBy(item)) || connected.find((item) => item.value !== primaryChoice) || connected[0];
    if (!choice) return;
    const row = rowFor(choice);
    setDraft((current) => ({ ...current, fallbacks: [...current.fallbacks, row] }));
    setEditing(draft.fallbacks.length);
  }
  function move(index, delta) {
    const rows = [...draft.fallbacks]; [rows[index], rows[index + delta]] = [rows[index + delta], rows[index]];
    void persist({ ...draft, fallbacks: rows });
  }
  function remove(index) {
    setEditing(null);
    void persist({ ...draft, fallbacks: draft.fallbacks.filter((_, i) => i !== index) });
  }
  async function switchBack() {
    try { await api(`/api/members/${encodeURIComponent(agent.id)}/model-routing/reset`, { method: "POST", body: "{}" }); setError(""); await loadHealth(); onChanged?.(); }
    catch (problem) { setError(problem.message); }
  }

  const inUseLabel = inUse >= 0 && savedRows[inUse] ? assignmentLabel(savedRows[inUse].harness, harnesses) : "";

  // Compact: the chat header's engine menu. Every fallback shows its engine
  // and model as pickers straight away, filled from what each connected
  // engine reports, and each change saves at once (ADR-0231).
  if (compact) {
    const choose = (index, update) => {
      const fallbacks = draft.fallbacks.map((row, i) => (i === index ? { ...row, ...update } : row));
      void persist({ ...draft, fallbacks });
    };
    const append = () => {
      const choice = connected.find((item) => item.value !== primaryChoice && !usedBy(item));
      if (!choice) return;
      const row = rowFor(choice);
      void persist({ ...draft, fallbacks: [...draft.fallbacks, row] });
    };
    return (
      <section className="mt-4 grid gap-3 border-t border-border/70 pt-4" aria-label="Fallbacks">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium">If {primaryLabel} can’t answer</span>
          <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs text-muted-foreground" disabled={!loaded || !connected.some((item) => item.value !== primaryChoice && !usedBy(item)) || draft.fallbacks.length >= MAX_FALLBACKS || saving} onClick={append}><Plus className="size-3.5" />Add</Button>
        </div>
        {inUse === null && primaryBlocked ? <p className="text-xs text-destructive">{primaryLabel} {reasonOf(primaryBlocked).phrase} and no fallback can answer right now.</p> : null}
        {inUse >= 0 && primaryBlocked ? (
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>Using {inUseLabel} while {primaryLabel} {reasonOf(primaryBlocked).phrase}. Back at {clock(primaryBlocked.blockedUntil)}.</span>
            <Button type="button" size="sm" variant="ghost" className="h-7 shrink-0 px-2 text-xs" onClick={switchBack}>Switch back</Button>
          </div>
        ) : null}
        {draft.fallbacks.length ? (
          <ol className="grid gap-4">
            {draft.fallbacks.map((row, index) => {
              const readiness = readinessFor(harnesses, row.harness.id, row.harness.account);
              const cooling = blocked(row);
              // Never the primary, never an engine another row already uses.
              const choices = connected.filter((choice) => choice.value === engineChoiceValue(row.harness) || (choice.value !== primaryChoice && !usedBy(choice, index)));
              return (
                <li key={index} className="grid gap-2 pl-6" data-fallback-row={index}>
                  <div className="relative flex items-center gap-2">
                    {/* The number sits in the row's left inset, so both lines of
                        every row start and end on the same two edges. */}
                    <span className="absolute -left-6 w-4 text-xs tabular-nums text-muted-foreground">{index + 1}</span>
                    <Select value={engineChoiceValue(row.harness)} disabled={saving} onValueChange={(value) => { const choice = connected.find((item) => item.value === value); if (choice) choose(index, { provider: "", ...rowFor(choice) }); }}>
                      <SelectTrigger aria-label={`Fallback ${index + 1} engine`} className="h-8 min-w-0 flex-1 text-xs font-medium"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {choices.map((choice) => <SelectItem key={choice.value} value={choice.value}>{choice.label}</SelectItem>)}
                        {!connected.some((choice) => choice.value === engineChoiceValue(row.harness)) ? <SelectItem value={engineChoiceValue(row.harness)}>{assignmentLabel(row.harness, harnesses)}{loaded ? " · unavailable" : ""}</SelectItem> : null}
                      </SelectContent>
                    </Select>
                    {inUse === index ? <Badge variant="secondary" className="shrink-0">In use</Badge> : null}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button type="button" variant="ghost" size="icon-sm" className="shrink-0 text-muted-foreground" aria-label={`Fallback ${index + 1} options`} disabled={saving}><MoreHorizontal className="size-4" /></Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem disabled={index === 0} onSelect={() => move(index, -1)}>Move up</DropdownMenuItem>
                        <DropdownMenuItem disabled={index === draft.fallbacks.length - 1} onSelect={() => move(index, 1)}>Move down</DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" onSelect={() => remove(index)}>Remove</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                  <div className="min-w-0">
                    <EngineModelEffort api={api} harness={row.harness} provider={row.provider || ""} workspace={agent.workspace} readiness={readiness} label={`Fallback ${index + 1}`} disabled={saving} onChange={(harness) => choose(index, { harness })} />
                  </div>
                  {cooling ? <span className="text-xs text-muted-foreground">{reasonOf(cooling).short} · tries again at {clock(cooling.blockedUntil)}</span> : null}
                </li>
              );
            })}
          </ol>
        ) : <p className="text-xs text-muted-foreground">{loaded && !connected.length ? "Connect another engine in Settings to add a fallback." : "No fallbacks. Add one so work carries on when this engine runs out."}</p>}
        {error ? <p className="text-xs text-destructive" role="alert">{error}</p> : null}
      </section>
    );
  }

  return (
    <section className="grid gap-5 border-t border-border/70 pt-7 lg:grid-cols-[220px_minmax(0,1fr)]" aria-label="Fallbacks">
      <div>
        <div className="flex items-center gap-1.5">
          <h2 className="text-sm font-medium">Fallbacks</h2>
          <Popover>
            <PopoverTrigger asChild>
              <button type="button" className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted/55 hover:text-foreground" aria-label="About fallbacks"><Info className="size-3.5" /></button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-80 text-sm leading-6">
              <p className="font-medium">Fallbacks</p>
              <p className="mt-1 text-muted-foreground">When {name}'s engine runs out of usage, is rate limited, signed out, overloaded or won't start, the next engine here carries on in the same chat, with the same memory and workspace. Squad goes back to the primary after five minutes, or now with Switch back.</p>
              <p className="mt-2 text-muted-foreground">Your permission choices stay in force. A fallback that uses an API key costs money with its provider. To fall back between one engine's models, set that in the engine itself.</p>
            </PopoverContent>
          </Popover>
        </div>
        <p className="mt-1 text-sm leading-6 text-muted-foreground">If {primaryLabel} runs out of usage or can't answer, {name} carries on with the next one. Chat, memory and workspace carry over.</p>
      </div>

      <div className="grid gap-3">
        {primaryBlocked ? (
          <div className="flex items-center justify-between gap-4 rounded-md bg-muted/45 px-3 py-2.5" role="status" data-fallback-status>
            <span className="flex min-w-0 items-center gap-2 text-sm">
              <Cpu className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              {inUse !== null
                ? <span>Using {inUseLabel} while {primaryLabel} {reasonOf(primaryBlocked).phrase}</span>
                : <span>{primaryLabel} {reasonOf(primaryBlocked).phrase} and no fallback can answer. Tries again at {clock(primaryBlocked.blockedUntil)}.</span>}
            </span>
            <Button type="button" size="sm" variant="secondary" className="shrink-0" onClick={switchBack}>Switch back</Button>
          </div>
        ) : null}

        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">{draft.fallbacks.length ? `In order, after ${primaryLabel}` : "No fallbacks yet."}</span>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Add fallback" disabled={!loaded || !connected.length || draft.fallbacks.length >= MAX_FALLBACKS || editing !== null || saving} onClick={add}><Plus className="size-4" /></Button>
        </div>

        {draft.fallbacks.length ? (
          <ol className="divide-y divide-border/60">
            {draft.fallbacks.map((row, index) => {
              const readiness = readinessFor(harnesses, row.harness.id, row.harness.account);
              const cooling = blocked(row);
              const status = cooling ? `${reasonOf(cooling).short} · tries again at ${clock(cooling.blockedUntil)}` : readiness && readiness.status !== "ready" ? `${readiness.detail || "Not ready"} Skipped until it can start.` : "";
              const isEditing = editing === index;
              const levels = effortLevelsFor(row.harness.id, readiness, row.harness.model);
              const providerId = row.provider || providerSettings?.defaultProvider || "autohandai";
              return (
                <li key={index} className="py-3" data-fallback-row={index}>
                  <div className="flex items-center gap-3">
                    <span className="w-4 text-xs tabular-nums text-muted-foreground">{index + 1}</span>
                    <Cpu className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm">{assignmentLabel(row.harness, harnesses)} <span className="text-muted-foreground">· {modelName(row.harness)}</span></span>
                      {status ? <span className="block text-xs text-muted-foreground">{status}</span> : null}
                    </span>
                    {inUse === index && !isEditing ? <Badge variant="secondary" data-fallback-in-use>In use</Badge> : null}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button type="button" variant="ghost" size="icon-sm" aria-label={`Fallback ${index + 1} options`} disabled={saving}><MoreHorizontal className="size-4" /></Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => setEditing(index)}>Change engine or model</DropdownMenuItem>
                        <DropdownMenuItem disabled={index === 0} onSelect={() => move(index, -1)}>Move up</DropdownMenuItem>
                        <DropdownMenuItem disabled={index === draft.fallbacks.length - 1} onSelect={() => move(index, 1)}>Move down</DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" onSelect={() => remove(index)}>Remove</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                  {isEditing ? (
                    <div className="mt-3 grid gap-3 pl-11">
                      <Select value={engineChoiceValue(row.harness)} onValueChange={(value) => { const choice = connected.find((item) => item.value === value); if (choice) patch(index, { harness: { id: choice.id, model: "", effort: "", ...(choice.account ? { account: choice.account } : {}) }, provider: choice.id === "autohand" ? providerSettings?.defaultProvider || "autohandai" : "" }); }}>
                        <SelectTrigger aria-label={`Fallback engine ${index + 1}`} className="h-9"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {connected.map((choice) => <SelectItem key={choice.value} value={choice.value}>{choice.label}</SelectItem>)}
                          {!connected.some((choice) => choice.value === engineChoiceValue(row.harness)) ? <SelectItem value={engineChoiceValue(row.harness)}>{assignmentLabel(row.harness, harnesses)} · unavailable</SelectItem> : null}
                        </SelectContent>
                      </Select>
                      {row.harness.id === "autohand" ? (
                        <Select value={providerId} onValueChange={(provider) => patch(index, { provider, harness: { ...row.harness, model: "" } })}>
                          <SelectTrigger aria-label={`Fallback ${index + 1} provider`} className="h-9"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            {providers.map((provider) => <SelectItem key={provider.id} value={provider.id}>{provider.label || provider.id}</SelectItem>)}
                            {!providers.some((provider) => provider.id === providerId) ? <SelectItem value={providerId}>{providerSettings?.providers?.[providerId]?.label || providerId} · unavailable</SelectItem> : null}
                          </SelectContent>
                        </Select>
                      ) : null}
                      <HarnessModelSelect api={api} harness={row.harness.id} account={row.harness.account || ""} executablePath={row.harness.executablePath} provider={row.provider || ""} workspace={agent.workspace} value={row.harness.model || ""} label={`Fallback ${index + 1} model`} onChange={(model) => patch(index, { harness: { ...row.harness, model } })} />
                      {levels.length ? <EffortSlider id={`fallback-${index}-effort`} levels={levels} value={row.harness.effort || ""} onChange={(effort) => patch(index, { harness: { ...row.harness, effort } })} /> : null}
                      <div className="flex gap-2">
                        <Button type="button" size="sm" disabled={saving} onClick={() => persist(draft, { closeEditor: true })}>{saving ? "Saving…" : "Done"}</Button>
                        <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => { setDraft(saved); setEditing(null); setError(""); }}>Cancel</Button>
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>
        ) : null}
        {loaded && !connected.length ? <p className="text-xs text-muted-foreground">Connect a coding engine in Engine settings to add a fallback.</p> : null}

        {error ? (
          <div className="flex items-center justify-between gap-3" role="alert">
            <span className="text-sm text-destructive">{error}</span>
            {dirty ? <span className="flex shrink-0 gap-1"><Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => persist(draft, { closeEditor: editing !== null })}>Retry</Button><Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => { setDraft(saved); setEditing(null); setError(""); }}>Discard</Button></span> : null}
          </div>
        ) : null}

        <label className="flex items-start justify-between gap-6 border-t border-border/60 pt-4">
          <span>
            <span className="block text-sm font-medium">Let {name} change its fallbacks</span>
            <span className="mt-1 block text-xs leading-5 text-muted-foreground">It can set this list itself, for example when you ask it to. It cannot turn this on.</span>
          </span>
          <Switch aria-label="Let this member manage fallbacks" checked={draft.allowAgentChanges} disabled={saving} onCheckedChange={(allowAgentChanges) => persist({ ...draft, allowAgentChanges })} />
        </label>
      </div>
    </section>
  );
}
