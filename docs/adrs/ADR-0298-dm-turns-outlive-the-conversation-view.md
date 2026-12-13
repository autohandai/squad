# ADR-0298: A direct-message turn outlives its conversation view

Status: accepted, 2026-11-30. From the implicit state machine review
(`docs/research/implicit-state-machines.md` on
`research/implicit-state-machines`, finding D4, top ten #6). Scoped down
from the review's recommendation; see Consequences.

## Context

A DM reply streams in App (`sendChat`), but the state that says a member's
turn is sending lived in `Conversation`: `chatSendingByAgent` (state),
`chatSendingRef` and `activeChatControllerRef` (the AbortController Stop
uses). Opening Channels, Settings or Mission Control unmounts
`Conversation` while `sendChat` streams on. Coming back mounted a fresh one
with all three empty, so:

- there was no Stop, and nothing could abort the stream still running;
- Enter called `sendPromptNow` instead of queueing (the "already sending"
  check read the empty ref), so a second turn went out, and only the
  bridge's own admission (`queued`) stopped it running beside the first.

`scripts/check-dm-turn-browser.mjs` reproduces it in the real app with a
fixture stream that never answers: against the old `App.jsx` it times out on
"Stop is still there after coming back".

Two smaller holes on the same path:

- DM streams had no client time limit, while channel replies stop at
  `CHAT_STREAM_CEILING_MS` (45 min 5 s). A connection that hangs without
  closing kept the member "sending" until the window closed.
- `steerNow` on a queue turn did `runQueueAction("stop").then(send)`, and
  `runQueueAction` returns null when Stop fails, so the steer was sent
  beside the turn it was meant to replace.

## Decision

- **`dmTurns`** (`src/lib/dm-turns.js`) is a registry of this window's DM
  turns by member: `begin` returns the AbortController, `end` clears only
  the turn it began (an older turn finishing late leaves a newer one),
  `abort` is Stop, and `subscribe`/`version` feed `useSyncExternalStore`.
  `Conversation` reads and writes it instead of its own state and refs, so a
  remounted conversation sees the turn that is still going.
- **DM streams take the channel ceiling.** `withCeiling(launch.signal, ms)`
  bounds a non-goal DM stream by `CHAT_STREAM_CEILING_MS`; when it fires the
  reply ends as an error ("the reply ran past 45 minutes, so Squad stopped
  waiting. Retry to ask again."), not as a Stop. Goals keep no ceiling.
  `anySignal` stands in for `AbortSignal.any`, which older WebViews lack.
- **A steer whose Stop failed goes back in the box** instead of being sent.

## Consequences

- `scripts/check-dm-turns.mjs` (registry, `anySignal`, ceiling; in
  `check:state-machines`) and `scripts/check-dm-turn-browser.mjs`
  (`check:state-machines:browser`, its own CI step after the web build).
  The browser check failed before the change and passes after.
  `check:chats:browser`, `check:chat-experience`,
  `check:member-by-chat:browser` and `check:execution-panel:browser` still
  pass.
- Not done, knowingly: the review's App-level `turnReducer(state,
  streamEvent)` over recorded event sequences, and functional message
  patches. The message rows (`loading|complete|error|stopped` plus
  `superseded`, `interrupted`, `declined`) are still patched from many
  places in `sendChat`, and `decidePermission` still spreads the
  render-time message, so a quick second answer can drop the first
  (suspected, not reproduced). A pending steer (`pendingSteerRef`) still
  lives in the view and is lost if you leave before the interrupted turn
  ends. `member-goals.js` still projects a paused or blocked goal to
  `complete`. Each is a separate change.
- The registry is per window: Quick Chat and the main window each know only
  their own turns, as before.

## Evidence, 2026-11-30: the registry broken on purpose

`check-dm-turns.mjs` was written before `dm-turns.js` but not run red, so
each behaviour was broken in turn (one edit, the check run, the edit
reverted). The first failing assertion each time:

| Broken | First failing assertion |
|---|---|
| `end` clears any turn (no controller match) | "a stale end is ignored" |
| `abort` doesn't abort | Stop reaches the stream (`first.signal.aborted`) |
| no change notifications | listeners hear begin, begin, end (`heard`) |
| `anySignal` ignores an already aborted signal | "an already aborted signal aborts it at once" |
| the ceiling timer never set | the ceiling aborts (`ceiling.signal.aborted`) |
| `timedOut()` always false | "it ran past the ceiling" |
| `timedOut()` true for a Stop | "a Stop is a Stop, not a timeout" |

The view wiring is what `check-dm-turn-browser.mjs` covers, and that check
was shown failing against the old `App.jsx`.

## Follow-ups (named, not done)

1. App-level `turnReducer(state, streamEvent)` for the message row
   lifecycle, with table tests over recorded event sequences.
2. Functional message patches in `sendChat`; `decidePermission` spreads the
   render-time message, so a quick second answer can drop the first
   (suspected).
3. A pending steer (`pendingSteerRef`) moved into `dmTurns`, so it survives
   leaving the chat.
4. `member-goals.js` projecting a paused or blocked goal to `complete`, which
   auto read-aloud treats as finished.
5. `streamError` reset on `fallback` (latent, masked by
   `fallback-router.mjs:99`).
6. An app-level test for the DM ceiling and for the steer whose Stop failed;
   both are covered only by the registry check and by reading.
