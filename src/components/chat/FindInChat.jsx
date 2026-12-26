import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";

import { Button } from "@/components/ui/button";

const MOST = 1000;
const canPaint = () => typeof CSS !== "undefined" && CSS.highlights && typeof Highlight !== "undefined";

/** Every place `query` appears in the messages under `root`, as ranges, top to bottom. */
function findRanges(root, query) {
  const wanted = query.toLowerCase(), ranges = [];
  if (!root || !wanted) return ranges;
  for (const message of root.querySelectorAll("[data-message-id] [data-selectable], [data-message-id] .chat-user-bubble")) {
    // A bubble can hold a selectable block: count its words once.
    if (message.parentElement?.closest("[data-selectable], .chat-user-bubble")) continue;
    const walker = document.createTreeWalker(message, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.data.toLowerCase();
      if (text.length !== node.data.length || !node.parentElement?.getClientRects().length) continue;
      for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + wanted.length)) {
        const range = document.createRange();
        range.setStart(node, at); range.setEnd(node, at + wanted.length);
        ranges.push(range);
        if (ranges.length >= MOST) return ranges;
      }
    }
  }
  return ranges;
}

/**
 * Find in this chat (ADR-0364): ⌘F or Ctrl F. The desktop window has no find
 * of its own. In a browser, pressing it again hands over to the browser's.
 * Starts at the newest match, since that is where the reader is.
 */
export function FindInChat({ anchorRef, watch }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [ranges, setRanges] = useState([]);
  const [at, setAt] = useState(0);
  const [place, setPlace] = useState(null);
  const input = useRef(null);
  const root = () => anchorRef.current?.parentElement;

  useEffect(() => {
    function onKey(event) {
      if (event.defaultPrevented || event.key.toLowerCase() !== "f" || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (document.activeElement === input.current || document.querySelector("[role='dialog'][data-state='open'], [role='alertdialog']")) return;
      event.preventDefault();
      setOpen(true);
      window.setTimeout(() => input.current?.select(), 0);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useLayoutEffect(() => {
    if (!open) return undefined;
    const viewport = anchorRef.current?.closest("[data-radix-scroll-area-viewport]") || root();
    const measure = () => { const box = viewport?.getBoundingClientRect(); if (box) setPlace({ top: Math.max(box.top, 0) + 8, right: Math.max(window.innerWidth - box.right, 0) + 16 }); };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, anchorRef]);

  useEffect(() => {
    if (!open) return undefined;
    const timer = window.setTimeout(() => { const found = findRanges(root(), query.trim()); setRanges(found); setAt(Math.max(found.length - 1, 0)); }, 80);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, query, watch]);

  useEffect(() => {
    if (!open || !ranges.length) return undefined;
    if (canPaint()) {
      CSS.highlights.set("squad-find", new Highlight(...ranges));
      CSS.highlights.set("squad-find-current", new Highlight(ranges[at]));
    }
    ranges[at]?.startContainer.parentElement?.scrollIntoView({ block: "center" });
    return () => { if (canPaint()) { CSS.highlights.delete("squad-find"); CSS.highlights.delete("squad-find-current"); } };
  }, [open, ranges, at]);

  if (!open || !place) return null;
  const move = (step) => { if (ranges.length) setAt((at + step + ranges.length) % ranges.length); };
  const close = () => { setOpen(false); setQuery(""); setRanges([]); };
  return (
    <div role="search" aria-label="Find in this chat" className="fixed z-30 flex items-center gap-0.5 rounded-md border border-border bg-popover py-1 pl-2.5 pr-1 shadow-sm" style={place}>
      <input ref={input} autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find in this chat" aria-label="Find in this chat"
        className="w-40 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        onKeyDown={(event) => {
          if (event.key === "Enter") { event.preventDefault(); move(event.shiftKey ? 1 : -1); }
          else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
        }} />
      <span role="status" className="min-w-14 px-1 text-right text-xs tabular-nums text-muted-foreground">{query.trim() ? ranges.length ? `${at + 1} of ${ranges.length}${ranges.length >= MOST ? "+" : ""}` : "None" : ""}</span>
      <Button type="button" variant="ghost" size="icon-sm" className="size-6" aria-label="Earlier match" disabled={!ranges.length} onClick={() => move(-1)}><ChevronUp className="size-3.5" /></Button>
      <Button type="button" variant="ghost" size="icon-sm" className="size-6" aria-label="Later match" disabled={!ranges.length} onClick={() => move(1)}><ChevronDown className="size-3.5" /></Button>
      <Button type="button" variant="ghost" size="icon-sm" className="size-6" aria-label="Close find" onClick={close}><X className="size-3.5" /></Button>
    </div>
  );
}
