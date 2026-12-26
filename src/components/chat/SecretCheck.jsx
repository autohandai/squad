import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { redactSecrets, secretToAskAbout } from "@/lib/secret-scan";
import { cn } from "@/lib/utils";

/**
 * Holds back a message with a key or password in it until the person decides
 * (ADR-0364). `stops(text)` is asked at send and says whether to wait.
 */
export function useSecretCheck() {
  const [held, setHeld] = useState(null);
  const passed = useRef("");
  return {
    held,
    stops(text) {
      const kind = passed.current === text ? "" : secretToAskAbout(text);
      passed.current = "";
      setHeld(kind ? { text, kind } : null);
      return Boolean(kind);
    },
    pass() { passed.current = held?.text || ""; setHeld(null); },
    clear() { setHeld(null); },
  };
}

/** The question itself, over the composer, for as long as the text is unchanged. */
export function SecretCheck({ check, draft, onSend, onReplace, className }) {
  if (!check.held || check.held.text !== String(draft || "").trim()) return null;
  return (
    <div role="alert" data-testid="secret-check" className={cn("flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs leading-5 text-muted-foreground", className)}>
      <p className="min-w-48 flex-1">This looks like it has {/^[AU]/.test(check.held.kind) ? "an" : "a"} {check.held.kind} in it. Sent messages are saved in the chat and go to the model.</p>
      <span className="flex shrink-0 gap-1">
        <Button type="button" size="sm" variant="outline" className="h-7" onClick={() => { const { text } = redactSecrets(check.held.text); check.clear(); onReplace(text); }}>Take it out</Button>
        <Button type="button" size="sm" variant="ghost" className="h-7" onClick={() => { check.pass(); onSend(); }}>Send anyway</Button>
      </span>
    </div>
  );
}
