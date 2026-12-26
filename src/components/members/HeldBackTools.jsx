import { Button } from "@/components/ui/button";
import { permissionsAtLevel, toolsHeldBack } from "@/lib/permission-policy";
import { cn } from "@/lib/utils";

/**
 * A member told to work whose tools are still off from when it was made only
 * to answer (ADR-0361): how many, and one button that turns them on. Nothing
 * when none are.
 */
export function HeldBackTools({ agent, updateAgent, className }) {
  const held = toolsHeldBack(agent?.permissions);
  if (!held || !updateAgent) return null;
  return (
    <div className={cn("flex items-center gap-3 text-xs leading-5 text-muted-foreground", className)} data-testid="tools-held-back">
      <p className="min-w-0 flex-1">{agent.name} was set up only to answer, so {held} tools are off, reading files or running commands among them.</p>
      <Button type="button" size="sm" variant="outline" className="h-7 shrink-0" onClick={() => updateAgent(agent.id, { permissions: permissionsAtLevel(agent.permissions, agent.permissions.permissionMode), updatedAt: new Date().toISOString() })}>Turn on</Button>
    </div>
  );
}
