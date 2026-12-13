# ADR-0297: The ownership boot keeps Squad open through a passing outage

Status: accepted, 2026-11-30. Restores what ADR-0123 promised. From the
implicit state machine review (`docs/research/implicit-state-machines.md` on
`research/implicit-state-machines`, finding D1, top ten #2).

## Context

`OwnershipBootstrap.jsx` mounts the app only for a verified ownership
context, and polls `/api/ownership/context` every second beside an
`EventSource` on `/api/ownership/events`, so a change of account or Squad
remounts the app in a fresh JavaScript realm.

It treated an outage as a change. The poll's catch was
`if (mounted.current) leave()` and the stream's `onerror` was
`if (mounted.current) leave()`. `leave()` sets `leaving` and
`setContext({ state: 'changing' })`, which unmounts App; on the next
successful answer `apply` sees `leaving` and calls `leave(next)`, which does
`window.location.replace('/squad')`. So one dropped poll (the bridge
restarting, a laptop waking) closed the conversation you were in, lost the
route, and killed every `/api/chat/stream` in flight.

ADR-0123 says a transient outage "shows one quiet line and recovers without a
reload", and App has that line (its presence poll and `bridgeReachable`).
The bootstrap unmounted App before the line could ever show. Found by
reading; not reproduced live in this change (the review suggests killing the
bridge with a chat open).

## Decision

- **`ownershipStep(mounted, event, { leaving })`** (`src/lib/ownership-boot.js`)
  is the decision table the component follows. Once the app is open, a
  failed poll and a dropped stream are `stay`: nothing unmounts, and the next
  answer decides. Only an answer whose generation, storage key or state
  differs, a malformed event or an explicit `squad:ownership-invalidated`
  is `leave`. Before the app opens, a failure shows the error with Retry and
  a dropped stream polls again, as before.
- The `EventSource` is left to reconnect on its own; the 1 s poll covers the
  gap.
- The review's fuller recommendation, a reducer with an explicit `away`
  state, was not needed: `stay` keeps the last verified context, and App
  already owns the away line.

## Consequences

- `scripts/check-ownership-boot.mjs` (in `check:state-machines`) is the table test,
  including "one failed poll keeps ready". It does not mount the component
  or drive a real bridge restart.
- While the bridge is down, the app keeps showing the last verified owner's
  data. If ownership changed during the outage, the app leaves on the first
  answer after it, as before; until then nothing can be read or written
  anyway, because the bridge is the one that's down.
- Left: the closure flags in the effect (`sequence`, `reloading`,
  `leaving`, `checking`, `hydrating`, `hydrated`) are unchanged.
