# ADR-0338 — Open the verified snapshot and keep pending edits

## Evidence

Issue #88 asked what can safely leave browser storage. Ownership startup
already requested the channels and current conversations. The window
then parsed its own copies and could fetch the same data again. The large
channel fixture in `scripts/check-channel-history-browser.mjs` holds
19,211,229 bytes of messages. Those records are needed for browsing, yet
a window can have no quota left even before it opens.

A first run of `check:conversation-history:browser` timed out after the
merged chat was visible. The test was inspecting the old browser mirror.
Reading `/api/owned/browser-state` after Open found the complete
600,000-character trace. The same check now waits for a saved follow-up
and verifies the original message order at both viewport widths.

## Decision

Pass the verified responses directly into the selected Squad. Store
preferences, roster view state and recovery data in the browser. Reuse
the existing revision, draft and single-writer safeguards in ADR-0309 and
ADR-0310. A failed save or page exit records pending edits. Recover a
previous draft only against its matching revision or preserve it for the
owner. Remove an old browser copy only when safe and still unchanged.

Keep the bridge as the durable copy. The storage and recovery guide
describes where that data lives. `check:storage-full:browser`,
`check:storage-quota` (including the draft-safety and one-saver checks)
and the backup browser check
exercise a full quota, conflicting drafts and a second window.

## Consequences

Opening a Squad still needs the local service, and large histories still
occupy memory. This does not paginate the service response. A hard crash
before the debounce or page-exit handler can lose the most recent
unacknowledged change. When a save fails and the browser also has no room,
the user must keep the window open or download the conversation draft.
See [storage and recovery](../storage-and-recovery.md).
