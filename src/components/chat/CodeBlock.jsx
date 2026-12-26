import { useState } from "react";
import { WrapText } from "lucide-react";

import { CopyButton } from "@/components/chat/CopyButton";
import { Button } from "@/components/ui/button";
import { ownedLocalStorage } from "@/lib/owned-storage";
import { cn } from "@/lib/utils";

const KEY = "autohandSquad.v1.wrapCode";
const quiet = "size-6 text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover/code:opacity-100 focus-visible:opacity-100";
// Longer than this may not fit the message column, so wrapping is offered.
const LONG_LINE = 80;

/**
 * A code block in a reply: copy, and for long lines a wrap toggle (ADR-0364).
 * The choice holds for this block now and is what the next blocks start with.
 */
export function CodeBlock({ code, language }) {
  const [wrap, setWrap] = useState(() => { try { return ownedLocalStorage.getItem(KEY) === "1"; } catch { return false; } });
  const long = String(code).split("\n").some((line) => line.length > LONG_LINE);
  function toggle() {
    setWrap(!wrap);
    try { ownedLocalStorage.setItem(KEY, wrap ? "0" : "1"); } catch { /* it holds for this block */ }
  }
  return (
    <div className="group/code relative">
      <pre className={cn("max-h-80 overflow-auto rounded-md border bg-background p-3 pr-9 font-mono text-xs leading-5 text-muted-foreground", wrap && long && "whitespace-pre-wrap break-words")}>
        <code>{code}</code>
      </pre>
      {/* The fence's language, so a reader knows a shell command from a config file. */}
      {language ? <span className="pointer-events-none absolute right-9 top-2 font-mono text-[10px] uppercase tracking-wide text-muted-foreground/70 transition-opacity group-focus-within/code:opacity-0 group-hover/code:opacity-0">{language}</span> : null}
      <span className="absolute right-1.5 top-1.5 flex gap-0.5 rounded bg-background">
        {long ? <Button type="button" variant="ghost" size="icon-sm" className={quiet} aria-pressed={wrap} aria-label="Wrap long lines" title={wrap ? "Don’t wrap long lines" : "Wrap long lines"} onClick={toggle}><WrapText className="size-3.5" /></Button> : null}
        <CopyButton text={code} label="Copy code" className={quiet} />
      </span>
    </div>
  );
}
