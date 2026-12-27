import { useState } from "react";

import { Button } from "@/components/ui/button";
import { accessChange, savedAnswers, saveAnswers, setUpOnlyToAnswer } from "@/lib/member-setup";
import { cn } from "@/lib/utils";

/**
 * A member whose tools are still off from when it was made only to answer
 * (ADR-0361): how many, and one button that turns them on. On Play it safe
 * the person can also leave it answering, and isn't asked again (ADR-0365).
 * Nothing when none are off.
 */
export function HeldBackTools({ agent, updateAgent, className }) {
  const [left, setLeft] = useState("");
  const held = setUpOnlyToAnswer(agent?.permissions);
  if (!held || !updateAgent) return null;
  const safe = agent.permissions.permissionMode === "restricted";
  const answers = savedAnswers(window.localStorage, agent.id);
  if (safe && (left === agent.id || answers.access === "answer")) return null;
  const turnOn = () => updateAgent(agent.id, { ...accessChange(agent, safe ? "interactive" : agent.permissions.permissionMode || "interactive"), updatedAt: new Date().toISOString() });
  return (
    <div className={cn("flex items-center gap-3 text-xs leading-5 text-muted-foreground", className)} data-testid="tools-held-back">
      <p className="min-w-0 flex-1">{agent.name} was set up only to answer, so {held} tools are off, reading files or running commands among them.{safe ? " Turned on, it asks you first." : ""}</p>
      <Button type="button" size="sm" variant="outline" className="h-7 shrink-0" onClick={turnOn}>Turn on</Button>
      {safe ? <Button type="button" size="sm" variant="ghost" className="h-7 shrink-0" onClick={() => { saveAnswers(window.localStorage, agent.id, { ...answers, access: "answer" }); setLeft(agent.id); }}>Leave off</Button> : null}
    </div>
  );
}
