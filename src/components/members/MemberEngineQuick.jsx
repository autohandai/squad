import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { HarnessSelect } from "./HarnessSelect";
import { EngineModelEffort } from "./EngineModelEffort";
import { harnessForAgent, harnessLabel, normalizeHarnessAssignment, readinessFor } from "@/lib/harness";
import { normalizeModelRouting, primaryRoute, runtimeRouting, securedModel } from "@/lib/model-routing";

/**
 * The primary engine, its model and its reasoning effort in the chat
 * header's engine menu (ADR-0299). Each choice saves at once, like the
 * fallback rows under it, through the same revision-checked member save as
 * the rest of the profile: a choice made against an older profile is refused
 * with the bridge's message and kept here with Retry. A new engine starts on
 * its default model, so a model the new engine doesn't offer never carries
 * over.
 */
export function MemberEngineQuick({ agent, api, harnesses = [], loading = false, onRefresh, provider = "", updateAgent, onSaved }) {
  const saved = harnessForAgent(agent);
  const savedKey = JSON.stringify(saved);
  const [draft, setDraft] = useState(saved);
  // Saves queue in updateAgent; the last choice wins. Controls stay enabled
  // meanwhile, so keyboard focus is not lost to a disabled trigger.
  const pending = useRef(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { setError(""); }, [agent.id]);
  useEffect(() => { if (!pending.current) setDraft(JSON.parse(savedKey)); }, [agent.id, savedKey]);
  const dirty = JSON.stringify(draft) !== savedKey;
  const readiness = readinessFor(harnesses, draft.id);
  const fallbacks = normalizeModelRouting(agent.modelRouting).fallbacks;

  async function save(next) {
    const harness = normalizeHarnessAssignment(next);
    setDraft(harness); setError(""); setSaving(true); pending.current += 1;
    const patch = { harness, updatedAt: new Date().toISOString() };
    // Switching onto an engine a fallback already uses puts the old primary
    // in its place (ADR-0291's rule); an empty list stays empty here, since
    // the person sees and edits the fallbacks right below.
    if (harness.id !== saved.id && fallbacks.length) {
      const previous = primaryRoute({ agent });
      patch.modelRouting = runtimeRouting(agent.modelRouting, { previous: { ...previous.harness, provider: previous.provider }, next: harness, catalog: harnesses }).modelRouting;
    }
    try {
      const result = await updateAgent(agent.id, patch, { checkRevision: true });
      if (result?.error) throw new Error(result.error);
      setError("");
      onSaved?.();
    } catch (problem) { setError(problem.message || "Could not save the engine."); } finally { pending.current -= 1; if (!pending.current) setSaving(false); }
  }

  const held = securedModel({ ...agent, harness: draft });
  const unready = readiness && !["ready", "checking", "unknown"].includes(readiness.status);
  return (
    <div className="grid gap-2" data-testid="primary-engine">
      <HarnessSelect
        api={api}
        id="chat-harness"
        label="Runs with"
        compact
        showAdvanced={false}
        value={draft}
        onChange={(next) => { if (next.id !== draft.id) void save(next); }}
        harnesses={harnesses}
        loading={loading}
        onRefresh={onRefresh}
        description=""
      />
      {held ? (
        <p className="text-xs text-muted-foreground">Model Security holds {agent.name || "this member"} to {held}. Change it in Permissions.</p>
      ) : (
        <EngineModelEffort api={api} harness={draft} provider={draft.id === "autohand" ? provider : ""} workspace={agent.workspace} readiness={readiness} onChange={(next) => void save(next)} />
      )}
      {saving ? <p className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status"><Spinner className="size-3" aria-hidden />Saving…</p> : null}
      {error ? (
        <div className="flex items-start justify-between gap-2" role="alert">
          <p className="text-xs text-destructive">{error}</p>
          {dirty ? (
            <span className="flex shrink-0 gap-1">
              <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={saving} onClick={() => void save(draft)}>Retry</Button>
              <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={saving} onClick={() => { setDraft(saved); setError(""); }}>Discard</Button>
            </span>
          ) : null}
        </div>
      ) : null}
      {!saving && !error && unready && !dirty ? (
        <p className="text-xs text-muted-foreground">{fallbacks.length ? `Saved. Until ${harnessLabel(draft.id)} is ready, the fallbacks below answer.` : `Saved. With no fallback, messages wait until ${harnessLabel(draft.id)} is ready.`}</p>
      ) : null}
      <p className="text-xs text-muted-foreground">Changes save as you make them and apply to the next message. Personality and permissions stay the same.</p>
    </div>
  );
}
