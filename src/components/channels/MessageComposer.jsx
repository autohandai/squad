import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowUp, AtSign, FileText, Folder, Maximize2, Minimize2, Paperclip, Smile, Square, TerminalSquare, Type, Users } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { foldMention } from "@/lib/channel-responders";
import { cn } from "@/lib/utils";
import { VoiceInputButton } from "@/components/chat/VoiceInputButton";

const EMOJI_SET = ["👍", "👀", "✅", "🎉", "🚀", "🐝", "✨", "❤️", "🙏", "🔥", "💡", "🧠", "🛠️", "📎", "🗓️", "😄"];

function mentionQuery(text, caret) {
  const before = text.slice(0, caret);
  const match = before.match(/(?:^|\s)@([\p{L}\p{M}\p{N}._:-]*)$/u);
  if (!match) return null;
  return { query: foldMention(match[1]), start: caret - match[1].length - 1 };
}

/**
 * Buzz-style composer: single calm bordered field, @ / attach / emoji /
 * format actions on the left, a round send button on the right, Enter to
 * send, Shift+Enter for a newline, and an @mention picker with keyboard
 * selection for `@here` and member handles.
 */
export function MessageComposer({
  placeholder = "Message",
  mentionItems = [],
  busy = false,
  disabled = false,
  value,
  onValueChange,
  onSubmit,
  submitLabel = "Send",
  submitBlocked = false,
  command = false,
  onStop,
  onAttach,
  attachLabel = "Attach",
  hint = "",
  autoFocus = false,
  lastSent = "",
  hasAttachments = false,
  attachmentsPending = false,
  focusRef = null,
  onPasteText,
}) {
  const [internal, setInternal] = useState("");
  const text = value === undefined ? internal : value;
  const setText = (next) => {
    if (value === undefined) setInternal(next);
    onValueChange?.(next);
  };
  const [dictating, setDictating] = useState(false);
  const textareaRef = useRef(null);
  const [tall, setTall] = useState(false);
  // Lets the conversation put the cursor here, at the end of what is written.
  useEffect(() => {
    if (!focusRef) return undefined;
    focusRef.current = () => window.requestAnimationFrame(() => {
      const element = textareaRef.current;
      element?.focus();
      element?.setSelectionRange(element.value.length, element.value.length);
    });
    return () => { focusRef.current = null; };
  }, [focusRef]);
  const listId = useId();
  const fileRef = useRef(null);
  const [mention, setMention] = useState(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [emojiOpen, setEmojiOpen] = useState(false);

  const mentionMatches = useMemo(() => {
    if (!mention) return [];
    const items = [{ id: "here", handle: "here", label: "@here", detail: "Everyone in this channel" }, ...mentionItems];
    return items.filter((item) => foldMention(`${item.handle} ${item.label}`).includes(mention.query)).slice(0, 8);
  }, [mention, mentionItems]);

  useEffect(() => {
    setMentionIndex(0);
  }, [mention?.query]);

  useEffect(() => {
    if (mention) document.getElementById(`${listId}-${mentionIndex}`)?.scrollIntoView({ block: "nearest" });
  }, [listId, mention, mentionIndex]);

  useEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    if (!text && tall) { setTall(false); return; }
    if (tall) { element.style.height = "50vh"; return; }
    element.style.height = "0px";
    element.style.height = `${Math.min(Math.max(element.scrollHeight, 40), 220)}px`;
  }, [text, tall]);

  useEffect(() => {
    if (autoFocus) textareaRef.current?.focus();
  }, [autoFocus]);

  function submit() {
    if (dictating) return;
    const body = text.trim();
    if ((!body && !hasAttachments) || busy || disabled || attachmentsPending) return;
    if (submitBlocked || onSubmit?.(body) === false) return;
    setText("");
    setMention(null);
  }

  function insertAtCaret(snippet, { replaceFrom = null } = {}) {
    const element = textareaRef.current;
    const caret = element?.selectionStart ?? text.length;
    const from = replaceFrom ?? caret;
    const next = `${text.slice(0, from)}${snippet}${text.slice(caret)}`;
    setText(next);
    requestAnimationFrame(() => {
      if (!element) return;
      element.focus();
      const position = from + snippet.length;
      element.setSelectionRange(position, position);
    });
  }

  function selectMention(item) {
    if (!mention) return;
    insertAtCaret(`@${item.handle} `, { replaceFrom: mention.start });
    setMention(null);
  }

  function onChange(event) {
    const next = event.target.value;
    setText(next);
    setMention(mentionQuery(next, event.target.selectionStart ?? next.length));
  }

  function onKeyDown(event) {
    if (dictating) return;
    if (event.nativeEvent?.isComposing) return;
    if (mention && mentionMatches.length) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setMentionIndex((index) => (index + 1) % mentionMatches.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setMentionIndex((index) => (index - 1 + mentionMatches.length) % mentionMatches.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        selectMention(mentionMatches[mentionIndex]);
        return;
      }
      if (event.key === "Escape") {
        setMention(null);
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent?.isComposing) {
      event.preventDefault();
      submit();
      return;
    }
    // Up in an empty composer brings back your last message here, as in a
    // member chat.
    if (event.key === "ArrowUp" && !text.trim() && lastSent && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      setText(lastSent);
      window.requestAnimationFrame(() => textareaRef.current?.setSelectionRange?.(lastSent.length, lastSent.length));
    }
  }

  function wrapSelection(marker) {
    const element = textareaRef.current;
    if (!element) return;
    const start = element.selectionStart ?? text.length;
    const end = element.selectionEnd ?? start;
    const selected = text.slice(start, end) || "text";
    const next = `${text.slice(0, start)}${marker}${selected}${marker}${text.slice(end)}`;
    setText(next);
    requestAnimationFrame(() => {
      element.focus();
      element.setSelectionRange(start + marker.length, start + marker.length + selected.length);
    });
  }

  const pickerOpen = Boolean(mention && mentionMatches.length);
  const canSend = !submitBlocked && (text.trim().length > 0 || hasAttachments) && !busy && !disabled && !attachmentsPending;

  return (
    <div className={cn("relative rounded-md border border-border/80 bg-background transition-colors focus-within:border-foreground/40", disabled && "opacity-60")}>
      {pickerOpen ? (
        <div id={listId} role="listbox" aria-label="Mention" className="absolute bottom-full left-0 z-20 mb-2 max-h-[min(22rem,48vh)] w-full max-w-sm overflow-y-auto rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-sm">
          {mentionMatches.map((item, index) => (
            <button
              key={item.id}
              id={`${listId}-${index}`}
              tabIndex={-1}
              type="button"
              role="option"
              aria-selected={index === mentionIndex}
              className={cn("flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm", index === mentionIndex ? "bg-muted" : "hover:bg-muted/60")}
              onMouseEnter={() => setMentionIndex(index)}
              onMouseDown={(event) => {
                event.preventDefault();
                selectMention(item);
              }}
            >
              <span className="grid size-6 shrink-0 place-items-center text-muted-foreground" aria-hidden="true">
                {item.avatar || (item.project ? <Folder className="size-4" /> : item.id === "here" ? <Users className="size-4" /> : <FileText className="size-4" />)}
              </span>
              <span className="min-w-0 flex-1 truncate font-medium">{item.label}</span>
              {item.detail ? <span className="max-w-[50%] truncate text-xs text-muted-foreground" title={item.detail}>{item.detail}</span> : null}
            </button>
          ))}
        </div>
      ) : null}
      <textarea
        ref={textareaRef}
        onPaste={(event) => { const pasted = event.clipboardData?.getData("text/plain") || ""; if (pasted.trim()) onPasteText?.(pasted); }}
        readOnly={dictating}
        value={text}
        rows={1}
        placeholder={placeholder}
        disabled={disabled}
        aria-label={placeholder}
        aria-autocomplete="list"
        aria-controls={pickerOpen ? listId : undefined}
        aria-activedescendant={pickerOpen ? `${listId}-${mentionIndex}` : undefined}
        className="block w-full resize-none bg-transparent px-3 pb-1 pt-3 text-sm leading-6 outline-none placeholder:text-muted-foreground"
        onChange={onChange}
        onKeyDown={onKeyDown}
        onBlur={() => setTimeout(() => setMention(null), 120)}
      />
      {tall || text.length > 320 || text.split("\n").length > 6 ? (
        <Button type="button" variant="ghost" size="icon-sm" className="absolute right-1 top-1 size-7 bg-background text-muted-foreground" aria-pressed={tall} aria-label={tall ? "Make the message box smaller" : "Make the message box taller"} title={tall ? "Smaller" : "Taller"} onClick={() => { setTall(!tall); textareaRef.current?.focus(); }}>
          {tall ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
        </Button>
      ) : null}
      <div className="voice-toolbar flex items-center gap-0.5 px-2 pb-2 text-muted-foreground">
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Mention" disabled={disabled} onClick={() => { insertAtCaret("@"); setMention({ query: "", start: (textareaRef.current?.selectionStart ?? text.length) }); }}>
          <AtSign className="size-4" />
        </Button>
        {onAttach ? (
          <>
            <input ref={fileRef} type="file" multiple className="sr-only" onChange={(event) => { onAttach(Array.from(event.target.files || [])); event.target.value = ""; }} />
            <Button type="button" variant="ghost" size="icon-sm" aria-label={attachLabel} disabled={disabled} onClick={() => fileRef.current?.click()}>
              <Paperclip className="size-4" />
            </Button>
          </>
        ) : null}
        <Popover open={emojiOpen} onOpenChange={setEmojiOpen}>
          <PopoverTrigger asChild>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Emoji" disabled={disabled}>
              <Smile className="size-4" />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-56 p-2">
            <div className="grid grid-cols-8 gap-1">
              {EMOJI_SET.map((emoji) => (
                <button key={emoji} type="button" className="grid size-6 place-items-center rounded text-base hover:bg-muted" onClick={() => { insertAtCaret(emoji); setEmojiOpen(false); }}>
                  {emoji}
                </button>
              ))}
            </div>
          </PopoverContent>
        </Popover>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Format bold" disabled={disabled} onClick={() => wrapSelection("**")}>
          <Type className="size-4" />
        </Button>
        <VoiceInputButton onActiveChange={setDictating} value={text} onValueChange={setText} disabled={disabled} noticeClassName="ml-1 max-w-[14rem]" />
        {hint ? <span title={hint} className="ml-2 hidden min-w-0 truncate text-xs sm:inline">{hint}</span> : null}
        <span className="flex-1" />
        {busy && onStop ? (
          <Button type="button" variant="outline" size="icon-sm" className="rounded-full" aria-label="Stop" onClick={onStop}>
            <Square className="size-3.5" />
          </Button>
        ) : (
          <Button type="button" size="icon-sm" className="shrink-0 rounded-md" aria-label={submitLabel} title={submitLabel} disabled={!canSend} onClick={submit}>
            {command ? <TerminalSquare className="size-4" /> : <ArrowUp className="size-4" />}
          </Button>
        )}
      </div>
    </div>
  );
}
