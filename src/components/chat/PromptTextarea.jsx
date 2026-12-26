import { forwardRef, startTransition, useEffect, useImperativeHandle, useRef, useState } from "react";

import { Textarea } from "@/components/ui/textarea";

/**
 * A textarea whose keystrokes never wait on the conversation.
 *
 * The visible value lives in local state, so each key press re-renders only
 * this component. The parent receives the draft through `onDraft` inside a
 * React transition, which keeps the expensive conversation render off the
 * input's critical path. When the parent changes the value itself (suggestion,
 * mention insert, clear on send) it passes a new `value`; the field adopts it
 * whenever it differs from what the field last reported.
 */
export const PromptTextarea = forwardRef(function PromptTextarea({ value = "", onDraft, onKeyDown, onSelect, onClick, onKeyUp, onPaste, onPasteText, control: Control = Textarea, ...props }, ref) {
  const [local, setLocal] = useState(value);
  const lastReported = useRef(value);
  const innerRef = useRef(null);
  useImperativeHandle(ref, () => innerRef.current);

  useEffect(() => {
    if (value !== lastReported.current) {
      lastReported.current = value;
      setLocal(value);
    }
  }, [value]);

  // Sent within the same moment as the last key: the parent went from empty to
  // empty and never saw the text, so the field has to clear itself.
  const latestValue = useRef(value);
  latestValue.current = value;
  useEffect(() => {
    const form = innerRef.current?.form;
    if (!form) return undefined;
    let timer = 0;
    const sent = () => {
      const text = innerRef.current?.value;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { if (text && !latestValue.current && innerRef.current?.value === text) { lastReported.current = ""; setLocal(""); } }, 250);
    };
    form.addEventListener("submit", sent);
    return () => { window.clearTimeout(timer); form.removeEventListener("submit", sent); };
  }, []);

  function report(target) {
    const next = target.value;
    const caret = target.selectionStart ?? next.length;
    lastReported.current = next;
    startTransition(() => onDraft?.(next, caret));
  }

  return (
    <Control
      ref={innerRef}
      value={local}
      onChange={(event) => {
        setLocal(event.target.value);
        report(event.target);
      }}
      onKeyDown={onKeyDown}
      onKeyUp={(event) => {
        onKeyUp?.(event);
        if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) report(event.currentTarget);
      }}
      onClick={(event) => {
        onClick?.(event);
        report(event.currentTarget);
      }}
      onSelect={onSelect}
      // Pasted text is reported apart from what was typed (ADR-0293).
      onPaste={(event) => {
        const text = event.clipboardData?.getData("text/plain") || "";
        if (text.trim()) onPasteText?.(text);
        onPaste?.(event);
      }}
      {...props}
    />
  );
});
