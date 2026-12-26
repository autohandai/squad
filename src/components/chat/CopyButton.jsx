import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";

import { Button } from "@/components/ui/button";
import { copyText } from "@/lib/copy-text";
import { cn } from "@/lib/utils";

/** What is highlighted inside `root`, or "". */
export function selectedWithin(root) {
  const selection = window.getSelection?.();
  if (!root || !selection || selection.isCollapsed || !root.contains(selection.anchorNode) || !root.contains(selection.focusNode)) return "";
  return selection.toString().trim();
}

/**
 * A quiet copy control for a reply or a code block. The icon turns into a
 * check for a moment when the copy worked, and the label says when it did
 * not; nothing claims "Copied" for a copy that never happened. With `within`
 * (a selector around the button), text highlighted in there is what gets
 * copied, and nothing highlighted copies the whole.
 */
export function CopyButton({ text, label = "Copy", className, size = "icon-sm", within = "" }) {
  const [state, setState] = useState("");
  const timer = useRef(0);
  // Read when the pointer goes down: the click itself may clear the highlight.
  const picked = useRef("");
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy(event) {
    event.stopPropagation();
    event.preventDefault();
    const ok = await copyText(picked.current || (typeof text === "function" ? text() : text));
    setState(!ok ? "failed" : picked.current ? "part" : "copied");
    picked.current = "";
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState(""), 1500);
  }

  const shown = state === "part" ? "Copied the highlighted text" : state === "copied" ? "Copied" : state === "failed" ? "Could not copy" : label;
  return (
    <Button
      type="button"
      variant="ghost"
      size={size}
      className={cn("size-6 text-muted-foreground hover:text-foreground", state === "failed" && "text-destructive", className)}
      aria-label={shown}
      title={shown}
      onPointerDown={(event) => { picked.current = within ? selectedWithin(event.currentTarget.closest(within)) : ""; }}
      onClick={copy}
    >
      {state === "copied" || state === "part" ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
    </Button>
  );
}
