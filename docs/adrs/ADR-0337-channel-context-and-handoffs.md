# ADR-0337 — Keep the handoff in the channel

## Evidence

In the roster rehearsal (#95–98 and #100), a fresh post started a new
thread. A reviewer could see the question yet miss the earlier review.
The composer reduced Tūī to @T. Even an explicit return mention was
discarded because the asker was also the previous sender. A coordinator's
answer inherited the time of its placeholder and appeared before its brief.

`scripts/check-channel-handover.mjs` exercises two threads, another
channel, a late completion and the return hop. The browser check in
`scripts/check-channel-handover-browser.mjs` uses a real bridge, types an
unaccented name and runs `!@Roster pwd`, then reopens the channel.

## Decision

Keep sessions per thread. On a member's turn, look up membership in the
saved channel. Supply its identifiers and recent published context, spending
the budget on this thread first. `savedChannelContext` caps the selection at
24 messages and 12,000 body characters, with at most 4,000 per message.
Earlier threads contribute published words only. A member can request
more by ID or an unambiguous channel name. Posting still requires the ID.

Keep Unicode letters in handles. Prefer an exact match, allowing an
unambiguous unaccented spelling. Explicit mentions can send a review
back to its asker. Ignore self and broadcast mentions on relay, stop at
three hops, and place each completed answer at its own completion time.

Only a person's direct channel submission enters the command path.
Resolve the project against the channel's registered directories and
show the target and output destination before submission. Save the result
as a channel entry. Quoted history, teammate replies and automated posts
cannot trigger this composer action.

## Consequences

Prior context costs prompt space and can omit an older decision. The
bounded relay can stop a longer conversation early. An answer may move
down the timeline as it finishes. A command's output is shared with
channel members, so private commands belong in a private conversation.
