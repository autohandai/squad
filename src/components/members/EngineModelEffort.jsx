import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { HarnessModelSelect } from "./HarnessModelSelect";
import { effortLevelsFor } from "@/lib/harness";

/**
 * One engine's model and reasoning effort, side by side and small: the chat
 * header's engine menu uses it for the primary and for every fallback row
 * (ADR-0231, ADR-0299). The model list comes from what that engine reports;
 * effort appears only when the engine and model take levels, and a model
 * change drops an effort the new model does not take.
 */
export function EngineModelEffort({ api, harness, provider = "", workspace = "", readiness, label = "", disabled = false, onChange }) {
  const name = (field) => (label ? `${label} ${field}` : field.charAt(0).toUpperCase() + field.slice(1));
  const levels = (model) => effortLevelsFor(harness.id, readiness, model || readiness?.defaults?.model || "");
  const current = levels(harness.model);
  return (
    <div className="flex items-start gap-2">
      <div className="min-w-0 flex-1">
        <HarnessModelSelect
          compact
          api={api}
          harness={harness.id}
          account={harness.account || ""}
          executablePath={harness.executablePath}
          provider={provider}
          workspace={workspace}
          value={harness.model || ""}
          label={name("model")}
          onChange={(model) => onChange({ ...harness, model, effort: levels(model).includes(harness.effort) ? harness.effort : "" })}
        />
      </div>
      {current.length ? (
        <Select value={harness.effort || "__default"} disabled={disabled} onValueChange={(effort) => onChange({ ...harness, effort: effort === "__default" ? "" : effort })}>
          <SelectTrigger aria-label={name("reasoning effort")} title="Reasoning effort" className="h-8 w-32 shrink-0 text-xs"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="__default">Default effort</SelectItem>
            {current.map((level) => <SelectItem key={level} value={level}>{level.charAt(0).toUpperCase() + level.slice(1)}</SelectItem>)}
          </SelectContent>
        </Select>
      ) : null}
    </div>
  );
}
