# ADR-0357: A change a member asked for waits in Inbox

2026-12-26

## Context

A member without **Manage the team** asks before it changes the squad. The
question stayed in the live reply for 15 seconds, because the shortest engine
tool timeout is under 30, and then the request was dropped. When nobody was
watching, as in a routine or a queued message, it was refused at once. The
person who came back a minute later found nothing to answer.

A longer wait is not possible: the engine ends the call, and the member would
not learn whether the change happened.

## Decision

- Keep the 15-second live question. If it is not answered, or nobody is
  watching, store the request and tell the member it is waiting.
- It is one more kind of row in Inbox, not a new page. The review shows every
  field. The answers are Allow once and Deny.
- Allow runs the same tool with the same arguments through every check again. It
  replaces the live question and nothing else: a block saved since, a removed
  member, a stale revision, a folder the member does not hold or a different
  grant still refuses it.
- It is marked before it runs. A crash in between leaves "check whether it
  happened", never a second run.
- A process started by a member gets 403 from the review route. `squad_requests`
  lets a member read the answers to its own requests.
- Reads are not queued. The same change asked twice is one row, ten can wait per
  member, and they expire after seven days.
- A suggested teammate that nobody answered goes to Inbox as the draft it
  already was. A live Deny still ends it.

## Consequences

- The member is not told when the person answers; it sees it the next time it
  asks with `squad_requests`. Waking a member for each answer was left out.
- An edit that carried a revision fails if the profile changed meanwhile, and
  the member has to ask again.
- Waiting requests keep their arguments on this computer until answered. Decided
  ones keep only the summary and the result.
- Permission prompts for an engine's own tools (shell, files) are not part of
  this. They belong to a running turn and still wait with it.
- The phone shows them as cards in its Inbox (added 2026-12-27). The phone app
  already draws any card the computer sends, so only the computer changed. No
  push notification is sent for one; it is seen when the phone opens Inbox.
