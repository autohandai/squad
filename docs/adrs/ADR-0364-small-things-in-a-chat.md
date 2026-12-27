# ADR-0364: Small things in a chat

Date: 2026-12-27. Status: accepted. With ADR-0360, fifteen improvements asked
for after comparing Squad with another assistant app.

## Decision

- **Reading.** Code wraps on request and the choice is remembered. ⌘F finds
  words in the open chat or channel, newest match first. Attached images open
  large, copy as a picture, and can be tried again when they fail.
- **Answering about a part.** Copy takes what is highlighted, or else the whole.
  Quote (⌘L) puts highlighted words in the message box, counted as pasted so
  Dreaming doesn't take them for the person's own (ADR-0293). In a browser ⌘L
  stays with the address bar unless something is highlighted.
- **Writing.** A long message can have a taller box. `@gmail` names an app and
  brings up the offer of ADR-0360. A message with a key or password waits for
  **Take it out** or **Send anyway**.
- **Elsewhere.** The minified chat list says when a member needs an OK or asked
  a question. Time zones are found by city or offset. Settings search works in
  a narrow window. What's new is in the account menu. An automation that needs
  an app says so above the Save button.

The secret question is stricter than the scan used for exports (ADR-0106). That
one also matches `token: optional` and commit hashes, which people write all
day; a warning that is usually wrong gets clicked away.

## Evidence

`check-chat-comforts-browser.mjs` uses each one in a real window, except the chat
list wording, which is tested as a function. It found three faults on the way:
"write to me@gmail.com" offered Gmail, hidden code buttons covered the end of a
line, and the automation offer was below the fold. All three are fixed.

## Consequences

- Quote, the taller box and the ⌘L shortcut are in direct messages and, since
  0.1.30, channels; not in Quick Chat or reply threads. Find isn't in Quick Chat or reply threads.
- Find doesn't match words split across bold or links, or inside interactive
  answers. Without the CSS Highlight API it scrolls to matches without marking.
- The secret question doesn't cover reply threads, attachments, `!` commands,
  slash commands or messages from the phone.
- The full sidebar has no preview line, so it doesn't show the waiting words.
- Labels are in English.
