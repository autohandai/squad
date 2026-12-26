# ADR-0358: Cline, Auggie CLI and Cursor are removed

2026-12-27

## Context

The owner asked for Cline, Auggie and Cursor to be taken off the engine list and
blocked. The public ACP registry still publishes all three, and Squad refreshes
its copy daily, so removing them from the bundled snapshot alone would bring them
back the next day. The owner's own squad had Cline and Auggie in many members'
saved fallbacks.

## Decision

- One list, `src/lib/removed-engines.js`, read by the browser and the bridge.
- The registry drops them however it was read: network, cache or bundled.
- Detection refuses them before looking for a program, so an executable pinned
  on a member cannot start one either.
- They leave saved fallbacks whenever routing is read. They are dropped quietly,
  not refused, so an older window can still save the rest of a member.
- A member whose **main** engine was one keeps the name and is told to choose
  another. Its fallbacks answer meanwhile. Moving it by itself would put its work
  on another account's bill.

## Consequences

- A member with one of these as its main engine and no fallback can't answer
  until someone picks an engine.
- Whether these products still exist was not checked; this is the owner's choice
  of what Squad offers. Bringing one back is removing its line.
- An older Squad on another computer still lists them until it is updated.
