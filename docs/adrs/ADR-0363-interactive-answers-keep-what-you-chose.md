# ADR-0363: Interactive answers keep what you chose, everywhere you chat

Date: 2026-12-27. Status: accepted. Builds on ADR-0331.

## Context

An interactive answer (a `fluid-ui` block) started empty after every reload,
kept the theme it was drawn with, was limited to the column's width, and could
only fill the composer in a direct message, Quick Chat or a channel, not in a
reply thread. Members were told little about when to use one.

## Decision

- What a person ticks, picks and types is kept on this computer, by the text of
  the answer: the newest 60 answers, up to 16,000 characters each.
- A theme change is sent to the open answer instead of drawing it again.
- **Open larger** shows the same answer in a dialog. Only one copy runs at a
  time, so two can't save over each other. Escape closes it from inside too.
- Reply threads offer Use in reply, and app and folder requests, like the chat.
- When an answer breaks, the person can ask for a fixed one in one click.
- Every member gets the same instructions, whichever engine it runs on.

The sandbox is unchanged: no network, no access to Squad.

## Evidence

`check-rich-replies.mjs` ticks and types in an answer, changes the theme, and
finds both in the larger view. It also found that Escape didn't close that view:
a key pressed inside the frame never reaches the window. `check-member-threads.mjs
--browser` uses an answer in a thread and in a channel.

That check already failed on `main`. It expected other channel threads to be
hidden from a member, but since 0.1.28 they are included on purpose, labelled
with their thread. It wasn't in CI, so nobody saw it. It is now.

## Consequences

- Choices stay on this computer. They don't reach the member until sent, and
  don't sync to the iPhone app.
- The same block sent twice shares its choices.
- Whether a member offers one is up to its model; no engine was tested live.
- Diagrams and page previews are drawn again on a theme change.
