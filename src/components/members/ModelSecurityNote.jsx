import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { modelSecuritySentence } from "@/lib/model-security";

const EFFORT = { none: "Off", normal: "Normal", extended: "Extended" };

/**
 * Where a picker would be while Model Security holds the member (ADR-0299).
 * The held values stay readable unless the person chose "Hide the model
 * picker in chat"; either way one sentence says why and where to change it.
 */
export function ModelSecurityNote({ agent, rule, showHeld = false, onOpenPermissions, className }) {
  if (!rule) return null;
  return (
    <div className={cn("grid gap-2", className)} data-testid="model-security-note">
      {showHeld ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs" data-testid="model-security-held">
          <dt className="text-muted-foreground">Runs with</dt><dd>Autohand Code</dd>
          <dt className="text-muted-foreground">Model</dt><dd className="truncate">{rule.model || "Provider's default"}</dd>
          <dt className="text-muted-foreground">Thinking</dt><dd>{EFFORT[rule.effort]}</dd>
        </dl>
      ) : null}
      <p className="text-xs text-muted-foreground">{modelSecuritySentence(agent, rule)}</p>
      {onOpenPermissions ? <div><Button type="button" variant="ghost" size="sm" className="-ml-2 h-7 px-2 text-xs" onClick={onOpenPermissions}>Open Permissions</Button></div> : null}
    </div>
  );
}
