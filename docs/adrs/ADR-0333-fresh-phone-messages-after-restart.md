# ADR-0333 — Admit fresh phone messages while recovered work waits

## Context

An idle Mac had a member with a queued phone message and a restart hold. The dispatcher skipped the whole member. In an isolated paired-host test, a newly sent message never reached running once the host had restored an older queued message. Clearing the pause would also have run the older message.

## Decision

Keep the durable receipt and per-member dispatcher for every new phone DM. Only a newly created item accepted from the authenticated phone handler in this process is eligible to pass a restart hold. A duplicate receipt returns the existing item. Fresh eligible messages retain their order. Regular busy, break, stop, manual pause and failure checks still apply. Preserve explicit pauses across restarts. Give the phone the item's current state and any applicable pause reason.

## Evidence and consequences

The paired-host test in `scripts/check-mobile-host.mjs` holds one old item through a restart, sends two fresh messages, observes running, queued and complete, then replays a delivery receipt. The older item stays queued. The relay integration in `services/squad-api/test/mobile-relay.test.ts` reads running and the completed reply through the encrypted relay route. A newly accepted message which has yet to run when Squad restarts is once again recovery work. The member can therefore handle a new conversation before completing an earlier held request. Resuming the held queue remains an explicit action.
