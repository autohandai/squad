# ADR-0333 — Admit fresh phone messages while recovered work waits

## Context

An idle Mac had a member with a queued phone message and a restart hold. The dispatcher skipped the whole member. In an isolated paired-host test, a newly sent message never reached running once the host had restored an older queued message. Clearing the pause would also have run the older message.

## Decision

Keep the durable receipt and per-member dispatcher for every new phone DM. Only a newly created item accepted from the authenticated phone handler in this process is eligible to pass a restart hold. A duplicate receipt returns the existing item. Fresh eligible messages retain their order. Regular busy, break, stop, manual pause and failure checks still apply. Preserve explicit pauses across restarts. Give the phone the item's current state and any applicable pause reason.

## Evidence and consequences

The paired-host test in `scripts/check-mobile-host.mjs` holds one old item through a restart, sends two fresh messages, observes running, queued and complete, then replays a delivery receipt. The older item stays queued. The relay integration in `services/squad-api/test/mobile-relay.test.ts` reads running and the completed reply through the encrypted relay route. A newly accepted message which has yet to run when Squad restarts is once again recovery work. The member can therefore handle a new conversation before completing an earlier held request. Resuming the held queue remains an explicit action.

## Fresh messages after Stop

The running Mac retained a Stop hold for Nadia with only a cancelled item. A new phone DM is an explicit request for a new turn. Bind its eligibility to the specific Stop or recovery hold in force when the item enters the queue. A later Stop holds it again. Pause and break still apply. Tell the agenda about a runnable phone arrival, as the desktop does, so speculative work can yield before the dispatcher checks for a busy member.

The paired host test stops the queue, sends a fresh request and reads its completed reply while an older item stays held. The history test reproduces a separate issue with 70 older queued items. Sort by time before applying the 60-turn window so the latest reply survives refresh. The page still has a fixed limit.
