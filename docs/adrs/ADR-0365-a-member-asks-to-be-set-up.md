# ADR-0365: A new member asks for what it lacks, in the chat

Date: 2026-12-27. Status: accepted. Amends ADR-0361.

## Context

The owner asked why members made by Chief of Staff or a leader "come with
things off", and for the member itself to ask to be set up, as a natural part
of the first conversation.

Read from the owner's saved squad: 14 of 22 members had 109 tools on `block`.
Eleven were made by request, eight of them on 2 December. Until 0.1.28
`create_member` gave every member the lowest rules whoever asked; since then it
gives the creator's own rules, or a working member's. Nothing said so to
members already made. Imported members and accepted suggestions (ADR-0106,
ADR-0345) still start low on purpose.

ADR-0361 was half a fix: its **Turn on** line showed only for Act on its own,
because "Play it safe holds nothing back". Most of the affected members were on
Play it safe, so they stayed silent. A level the person chose and one a member
was merely born with look the same in the saved record, so it has to be asked.

## Decision

- Until the person's first message, the member says what it can't do and asks,
  one question at a time: how to work (tools), which folder, the app its role
  points at. Last come tasks it could start with. Each question comes from its
  saved state, so a member with nothing missing opens as before.
- The answer takes effect at once and the member says what came of it. What it
  says about a folder is the folder's own profile, never a stock line.
- An answer is kept and that question isn't asked again. Typing a message
  instead ends the exchange. In a chat already under way, one line above the
  composer offers **Turn on** or, on Play it safe, **Leave off**.
- Turning tools on from Play it safe gives Ask me first, not Act on its own.
- The member never widens its own access. The person presses the button.
- No model is asked: it is instant, costs nothing and can't promise anything
  the member isn't set up for (the rule of ADR-0034).

The owner asked for variable-ratio reinforcement, reward prediction error,
habituation and neuroplasticity. What is built: small steps with an immediate
result, a result that is news because it comes from the person's own files, and
no repeated prompt to grow blind to. Random rewards were left out on purpose.
They make people check an app more, not get more done, and this is a work tool.

## Evidence

`check-member-setup.mjs` runs the exchange in a real window against a real
bridge and reads the saved permissions back. It found that the keyboard's
place was lost after each answer, because the next buttons were still disabled
when focus moved to them.

## Consequences

- Members already told to Play it safe on purpose are asked once too.
- Answers are kept in the browser's storage on this computer, so another
  computer or a cleared browser asks again.
- The role-to-app guess is a short English word list. No match, no question.
- Gmail and Calendar still need a Google client or Composio (ADR-0360).
- The exchange isn't part of the saved conversation: the member doesn't see it,
  and it is gone after a reload. The phone and Quick Chat don't have it; Quick
  Chat has the Turn on line.
- The team card said new members "ask before writing". They have acted on their
  own since their default changed; the card now says that. The default stays.
