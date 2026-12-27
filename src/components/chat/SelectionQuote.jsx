import { useEffect, useRef, useState } from "react";
import { TextQuote } from "lucide-react";

import { Button } from "@/components/ui/button";

const MOST = 2000;

/** Highlighted message text in the conversation around `anchor`: { text, rect } or null. */
function highlighted(anchor) {
  const selection = window.getSelection?.();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const inMessage = (node) => (node?.nodeType === 1 ? node : node?.parentElement)?.closest?.("[data-message-id], [data-channel-message-id]");
  const from = inMessage(selection.anchorNode), to = inMessage(selection.focusNode);
  if (!from || !to || !anchor?.parentElement?.contains(from) || !anchor.parentElement.contains(to)) return null;
  const text = selection.toString().trim().slice(0, MOST);
  return text ? { text, rect: selection.getRangeAt(0).getBoundingClientRect() } : null;
}

export const asQuote = (text) => String(text).split("\n").map((line) => `> ${line}`.trimEnd()).join("\n");

/**
 * Ask about part of a message (ADR-0364): highlight it and choose Quote, or
 * press ⌘L (Ctrl L). With nothing highlighted ⌘L goes to the composer. A
 * browser keeps ⌘L for its address bar unless something is highlighted.
 */
export function SelectionQuote({ anchorRef, onQuote, onFocus }) {
  const [found, setFound] = useState(null);
  const act = useRef(null);
  act.current = { onQuote, onFocus };
  const quote = (text) => { act.current.onQuote(asQuote(text)); window.getSelection?.()?.removeAllRanges(); setFound(null); };
  const quoteRef = useRef(quote);
  quoteRef.current = quote;

  useEffect(() => {
    const show = (event) => { if (!event.target?.closest?.("[data-quote-action]")) window.setTimeout(() => setFound(highlighted(anchorRef.current)), 0); };
    const hide = () => setFound(null);
    const changed = () => { if (window.getSelection?.()?.isCollapsed) hide(); };
    function onKey(event) {
      if (event.defaultPrevented || event.key.toLowerCase() !== "l" || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (document.querySelector("[role='dialog'][data-state='open'], [role='alertdialog']")) return;
      const now = highlighted(anchorRef.current);
      if (!now && !window.__TAURI_INTERNALS__) return;
      event.preventDefault();
      if (now) quoteRef.current(now.text); else act.current.onFocus?.();
    }
    document.addEventListener("pointerup", show);
    document.addEventListener("keyup", show);
    document.addEventListener("selectionchange", changed);
    document.addEventListener("scroll", hide, true);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerup", show);
      document.removeEventListener("keyup", show);
      document.removeEventListener("selectionchange", changed);
      document.removeEventListener("scroll", hide, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [anchorRef]);

  if (!found) return null;
  const top = found.rect.top > 88 ? found.rect.top - 36 : found.rect.bottom + 8;
  const left = Math.min(Math.max(found.rect.left + found.rect.width / 2, 56), window.innerWidth - 56);
  return (
    <div data-quote-action className="fixed z-40 -translate-x-1/2" style={{ top, left }}>
      <Button type="button" size="sm" variant="outline" className="h-7 gap-1.5 bg-popover text-xs shadow-sm" onMouseDown={(event) => event.preventDefault()} onClick={() => quote(found.text)}>
        <TextQuote className="size-3.5" />Quote
      </Button>
    </div>
  );
}
