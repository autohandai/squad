# ADR-0345 Suggest one missing teammate and wait for review

15 December 2026. [Feature specification](../integration/teammate-suggestions.md).

## Context

Squad already has three nearby actions. Channel suggestions bring in someone
on the roster. A proposed team arrives with a particular reply.
`squad_create_member` can write a profile during an authorized turn.
Recurring work can span several conversations and members. It calls for a
durable decision with an explanation that still makes sense a week later.

The bridge already records the words a person typed, separately from the
assembled prompt, and retains a bounded run history. Inspecting
`finishChatRun` showed that it persists completed chat turns directly.
Listening only for launch completion events would miss these requests.

## Decision

Keep recognition in the long-lived owner worker. Coalesce completed chats,
check again on startup and use a 30-minute timer to retire stale evidence.
Count distinct successful requests using the ownership marks from ADR-0293
and the 200-record history limit from ADR-0113. Start with three similar
requests in 14 days. Store counts, dates and a suggested job description.
No model needs the history to make that decision.

Give members a separate MCP tool to explain an opportunity outside those
rules. Show their recommendation under their name. The server checks session,
member, tool policy and roster. It rejects unexpected fields and recognizable
credentials. A suggestion cannot authorize its own acceptance.

Both sources share one Inbox decision per role, at most three pending, with
a 30-day cooldown after a decision. Limit new recommendations to one per
member per day. The person can edit the profile or dismiss it. Only approval
calls the existing member creator with a stable request ID, restricted
initial access and no assigned projects. The existing stream carries an
invalidation and each window reloads its own snapshot.

## Evidence

- `bun run check:teammate-suggestions` exercises the 11 categories, the
  14-day boundary, deduplication, deleted history, role coverage, input
  validation, ownership changes, cooldowns and a failed write. Two concurrent
  approvals called the creator once.
- After `bun run build`, `bun run check:teammate-suggestions:browser`
  completed three owner turns with no window, restarted the worker and found
  the same draft. A managed MCP call added another row to the open Inbox.
  Editing and accepting opened the new member's chat. Dismissal and switching
  off survived the subsequent checks. The narrow review fit at 390 CSS pixels.
  This uses an isolated account and a controlled engine with the real server
  and browser. Live model behaviour and signed desktop packaging remain
  separate checks.

## Consequences

Rules cost no inference and keep the analysis local. They can misclassify
ambiguous requests, miss other languages and overlook expertise under an
unusual title. A busy squad can exhaust its history before 14 days. Members
can supply a reason without three machine-matched examples, so their reasons
remain recommendations to evaluate. The initial limits can delay a useful
fourth suggestion. Approval creates an idle member. Granting access and scheduling any work remain
separate decisions.
