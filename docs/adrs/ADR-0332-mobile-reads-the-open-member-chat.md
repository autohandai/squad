# ADR-0332 — The phone reads the open member chat

## Context

In a live member chat the saved desktop conversation held 50 rows and its run transcript held 46. The four saved-only rows included a welcome, two automation results and a folder notice. Scheduled jobs could also arrive separately. Reconstructing the chat from runs alone dropped saved notes. A stopped or cancelled send could leave a separate phone delivery bubble after the host had settled it.

## Decision

Read the selected member’s saved rows in the current owner context, merge the run transcript and reconcile the durable queue using the desktop helpers. Keep member-only rows and return a scheduled result once. An acknowledged request belongs to its member and sending device. Requests with different known IDs can share the same text. Test these cases with `node scripts/check-mobile-history.mjs` and the phone protocol with `bun run check:mobile`.

## Consequences

The phone can show notes produced while its app was closed, and retire a local delivery bubble even if its queued send was cancelled. The wire response remains bounded to the latest 60 turns of the open chat. Archives have a separate lifecycle. Legacy rows without IDs still require matching by text and time.
