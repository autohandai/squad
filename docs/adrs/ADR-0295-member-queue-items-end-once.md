# ADR-0295: A member queue item ends once, says how, and is pruned

Status: accepted, 2026-11-30. Amends ADR-0111 (durable member queues). From
the implicit state machine review (`docs/research/implicit-state-machines.md`
on `research/implicit-state-machines`, finding D20, top ten #10).

## Context

A queue item moves queued → running → done, failed or cancelled
(`server/queues/store.mjs`, `QUEUE_STATUSES`). What the code did:

- `QueueStore.transition()` was a bare `Object.assign`, so nothing stopped a
  finished item from moving again. The dispatcher guarded the obvious late
  result with `if (item.status !== "running") return`, but the store itself
  allowed any move.
- When an item finished, the dispatcher emitted
  `chat.finished { status: item.status === "done" ? "completed" : "failed" }`.
  A follow-up the person cancelled was therefore a failed chat: the
  notification policy turned it into "Eva could not reply", and the Telegram
  bridge (which always notifies failures) sent it too.
- Finished items were never removed (only the rollback of a failed enqueue
  deleted one), and every progress event during a turn called `save()`,
  which clones every item and rewrites `queues.json`. That is the shape of
  #87: fine for a week, slow after months of history. Read from the code;
  the old write count was not measured.

## Decision

- **One table of moves.** `canMoveQueueItem(from, to)`: queued → running,
  failed or cancelled; running → done, failed or cancelled; done, failed and
  cancelled are final. `transition()` ignores a move the table refuses and
  any change to a finished item, so a late result cannot rewrite a cancelled
  item. Restart recovery (running → failed) is one of the allowed moves.
- **Cancelled reports as stopped.** `chat.finished` maps done → completed,
  cancelled → stopped, failed → failed, the vocabulary member runs already use
  (`stopRun`). The notification policy ignores a stopped chat, and the
  Telegram bridge now returns early for one.
- **Progress saves at most once a second.** `saveSoon()` coalesces progress
  events; any other save (the turn finishing) writes them at once.
- **Finished items are pruned** on each save: older than 30 days (the phone
  receipt window, ADR-0294, since `clientRequestId` dedupe reads these
  items) or past 200 per member, oldest first. Queued and running items are
  never pruned.

## Consequences

- `scripts/check-queue-lifecycle.mjs` (in `check:state-machines`, its own CI step)
  covers the table, a late result on a cancelled item, cancel → stopped with
  no notification, progress coalescing and both prune rules. The bridge-level
  `check:queues` still passes.
- A progress update can be lost if Squad quits within a second of it; the
  item's final state is still written when the turn ends, and a crash marks
  it interrupted as before.
- A finished item older than 30 days drops out of the conversation's queue
  history. A phone retry of a message that old is no longer deduped by the
  queue (its phone receipt has expired too).
- Not done: the review's suspicion that an item can be marked done while the
  same turn's run failed through `engineGaveUp`. That belongs to the run
  lifecycle (top ten #3), not the queue.

## Evidence, 2026-11-30: each rule broken on purpose

Before the change `check-queue-lifecycle.mjs` only failed on a missing
export, which proves nothing about its assertions. So each rule was broken
in turn (one edit, the check run, the edit reverted), and each time the
check failed at the assertion that rule owns:

| Broken | First failing assertion |
|---|---|
| `transition()` without the table guard | "a finished item never moves again" |
| `canMoveQueueItem` allowing every move | "queued -> queued" (the table) |
| `cancelled` missing from the `chat.finished` map | "a cancelled item is a stopped chat, not a failed one" |
| progress calling `save()` per event (the old code) | "50 progress events must not rewrite queues.json 50 times (wrote 52)" |
| no per-member cap | "at most 200 finished items per member" |
| no 30-day cut | "finished items older than 30 days are pruned" |

The "wrote 52" line is the measured write count with the old per-event
save, which replaces the unmeasured number taken out of Context earlier.

## Wait for the published result in the lifecycle check

GitHub Actions run 49101805958 observed `done` but no `chat.finished`
event. `QueueStore.transition` sets the in-memory status before awaiting
the save. The dispatcher publishes the event afterwards. Injecting an 80 ms
save in a local copy of `scripts/check-queue-lifecycle.mjs` reproduced
the mismatch with the original 20 ms sleep.

Wait for the actual starts, progress and per-item completion signals with
a bounded timeout. Exercise a dispatch tick for the duplicate phone retry.
Slow failures can take longer to report. No scheduling, persistence or
notification timing in the app changes.
