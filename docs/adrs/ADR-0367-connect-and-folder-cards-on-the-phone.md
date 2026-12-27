# ADR-0367: Connect an app and allow a folder from the phone

Date: 2026-12-28. Status: accepted. Extends ADR-0252, ADR-0360, ADR-0362.

## Context

A member that needs an app or a folder writes a `connect` or `folder` block,
which the desktop draws as an offer. The phone showed the JSON. ADR-0360 left
that undone, and the owner asked for it.

## Decision

- **Cards, not a new screen.** The bridge turns the asks into cards (contract
  0.21). The phone draws any card kind, so the wording and the rules live here,
  from the same `src/lib` helpers the desktop uses. The block is taken out of
  the reply, the chat preview and notifications.
- **Allowing is done by the bridge.** A folder goes through the revisioned
  folder route, the connector switch through the revisioned permission route.
  A stale save from a window can't undo it unseen.
- **Signing in happens in the Squad window.** The app's sign-in returns to
  this computer's loopback address, which a phone can't open. The window opens
  the ordinary install dialog, one window at a time, as team cards do.
- **The member is sent on once.** The message carries the card's id as its
  receipt, so a retry, the window and a phone refresh can't send it twice.
- **What Squad notices by itself** (ADR-0360's words, ADR-0362's refusals) is
  offered only under the newest exchange. Not now holds for a week.

## What was learnt

The first run of `check-mobile-offers.mjs` never opened the dialog. Rendering
looked at fault, then the catalogue lookup; both were fine. The claim route
used a validator that didn't exist, and the window treats a failed claim as
"another window has it", so nothing was logged. The check now covers the claim.

## Evidence

`check-mobile-offers.mjs`: real bridge, sealed phone packets and the real
window. A folder allowed and the member going on once; a sign-in closed; a
sign-in finished; an app allowed without the computer; Not now remembered.

## Consequences

- A paired phone can now widen what a member may reach. It could already allow
  a command. Only the person's own phone, paired and approved here, can do it.
- The sign-in needs the Squad window open. It waits up to a day.
- Not in the phone's Inbox, no notification, and not in group chats.
- The card store now keeps the member's one-line reason and the folder's path.
  It still keeps no message text; the request is read again when needed.
