# ADR-0368: What members learn together, they share

Date: 2026-12-29. Status: accepted (owner request).
Extends ADR-0156 and ADR-0293. Amends ADR-0316: a memory saved in a channel is
no longer private to the member who saved it.

## Context

The owner asked for three things: close the gaps on the Memory page, check that
dreaming works, and have members share by default what they learnt working
together in a group or channel.

A read-only look at the owner's own squad (22 members, 104 collected records):

- **Dreaming ran but had almost nothing to read.** 8 runs, 5 of 22 members, 2
  lines saved, no errors. Only 7 of 97 runs marked as the person's held typed
  words. Channel and group messages were left out by design, "Send now" on a
  queued message dropped the mark, and the iPhone app never sends it.
- **"One shared view" was not true.** Nothing recorded which channel a memory
  came from, so none could be shared there. The writers held identical copies
  of the same facts, each private.
- **About half of the records were Squad's own template text**, such as
  "Created from Autohand Squad."
- The graph showed 22 islands with initials, repeated colours and labels too
  small to read. Nothing on the page mentioned dreaming.

## Decision

**Sharing**

- A memory records the channel or group its member was working in (`origin`).
  The other members there now can read it, in any turn, with the author's name
  and the channel. Membership is read each time: leaving ends it at once.
- One switch in Settings › Memory turns this off for the squad (`shareWork`, on
  by default). Keep private does it for one memory. A member can save with
  scope `private`.
- What is learnt in a one-to-one chat stays with that member (ADR-0316).
- The person can share a memory with a whole channel. That is their explicit
  choice, so the squad switch does not undo it.
- A channel turn starts with what the others learnt there. Lines shared by name
  reach the prompt too. Recall names who learnt a line and where.
- Members on another computer read only that computer's library.

**Older memories are suggested, not shared.** They have no recorded channel. A
private line that names two or more of a channel's other members, or that two of
its members both keep, is offered on the page, and the person decides. In the
owner's squad that is 16 lines for one channel.

**Dreaming**

- What the person posts to a channel or group from the app is read, by one
  member per message. Reading it by each recipient would save the same line
  several times. Scripts, relays, handoffs, automations and remote messages are
  still never read as the person's words.
- The Memory page has a Dreaming tab: what waits, why nothing happens, when the
  next one runs, Tidy now, what each dream changed, and Undo. Undo leaves a
  line that someone changed afterwards.

**The page**

- The graph shows faces, a colour per member, lines between members who share,
  and names that stay readable. It can be grouped by channel.
- The list folds copies into one row, sorts, filters by reader, source and
  channel, and acts on several at once. Forget can be undone until Squad
  restarts; what was forgotten is never written to disk.
- Template text is left out of the library (104 records became 52). Backups still carry it.
- The limit of saved memories goes from 200 to 1,000, and the page says when it
  is nearly full.

## What was learnt

- The first reading was that dreaming was broken. It was not: the rule on whose
  words count was right for one-to-one chats, and left out the places the owner
  mostly works in.
- `check-dreaming` pinned "a group chat is not read". That case now says the
  opposite for messages posted from the app, and keeps the refusal for a
  script, a relay and an automation in the same group.

## Evidence

- `check-shared-work`: 55 checks of readers, prompts, dreams, undo and the
  person's tools, on an isolated state folder.
- `check-shared-work-browser`: 22 members in Chromium, in light, dark and phone
  sizes. It types a message in a channel and sees it wait for one dream.

## Consequences

- Members on different engines read each other's channel lines, so a line one
  member learnt in a channel can reach another member's provider.
- **Messages typed on the iPhone still don't count.** The bridge accepts the
  mark, but the phone app has to send it. That needs an app update.
- Suggestions only catch lines that name members or are held twice. Other shared work is missed.
- Copies in members' own profiles or files can't be combined from the page.
- Dreams from before this change can't be undone.
- No dream was run on a paid engine for this work; the checks use a stand-in.
