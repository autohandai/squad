# ADR-0310: One window saves the conversations

Status: accepted, 2026-12-01. Follows ADR-0309; a first step of the merge it
describes.

## Context

Every window saved the whole direct-message history 750 ms after a change, from
the revision it had last read. Messages reach the other windows by
BroadcastChannel, so with two open both saved from one revision: the bridge
answers one with 409 (`check-one-saver` gets it from the real route), and that
window stops saving until it is reloaded. Quick Chat counts: same process, web
data and origin, and closing it only hides it (ADR-0309).

## Decision

1. **The windows of one profile elect one** (`src/lib/conversation-saver.js`).
   The others send it what changed in them since they were last in step, by
   member and message id, and `flush` resolves when the bridge has it. Export
   backup waits for that.
2. **Web Locks** pick it where they exist: the browser frees a lock when its
   window closes or crashes. `navigator.locks` came with Safari 15.4, that is
   WKWebView on macOS 12.3; Squad supports 12.0, and it needs a secure context.
   Without it, a **lease** in the shared storage is renewed every 3 s and expires
   after 12 s. Two windows can both believe they hold it briefly; the bridge's
   revision check turns one away, and since it isn't the holder any more it hands
   over instead of stopping.
3. **A saver that doesn't answer is replaced.** It says at once that it has the
   changes, so one that is asleep (4 s without that) is told from one that is
   only slow (32 s). Waking, its late save is refused and it hands over. A hidden
   window steps aside for a visible one; alone, it is elected again.
4. **Taking over starts from the bridge:** its newest state with this window's
   own changes on top, and what this window never saw comes into its view.
   Without that, a window elected late would save over what it never received. A
   save of the old holder landing in between is caught up with, twice at most.
5. **Rules for one message in two windows:** unchanged here takes theirs; a
   finished reply never goes back to loading; else the later `updatedAt`; else
   what the saver has. A deletion counts unless the saver changed the message
   since. A conversation put away here keeps its cutoff. A member missing from a
   window is a roster not loaded, never a deletion.
6. **A refused saver steps aside,** so one window's dead end is not everyone's.
   It is told, its draft is kept and flagged (ADR-0309), and the others go on
   from the bridge.
7. **The launch adds the disk's conversations to the bridge's** instead of
   replacing them. The disk holds whichever window wrote last, and the revision
   beside it may come from one that knew more.

## Consequences

- **Not solved: windows that don't share storage.** Another browser, or the same
  bridge as `localhost` instead of `127.0.0.1`, elects its own saver. Such a
  window catches up when it starts saving; a conflict after that is today's 409,
  with the draft kept. That is the merge ADR-0309 leaves as a design. Phones and
  members on other computers don't use this route.
- Catching up on taking over is a merge, limited to that moment, with rule 5's
  loose end: two edits of one message without `updatedAt` keep the saver's.
- A window that handed over an edit the saver rejected shows its own version
  until it is reloaded or takes over.
- A message deleted in the last 750 ms before a reload can come back (7).
- A handover carries whole messages, traces included, between windows.
- Saving can be 4 s late when the saver just went to sleep.
- A refused save still ends saving for that window; the 8 MiB route is unchanged.
- **Not run:** the app, two real windows, Quick Chat's visibility when hidden,
  and whether WKWebView offers Web Locks on Squad's `http://127.0.0.1`. The
  fallback is there because that is unknown.

Evidence: `node scripts/check-one-saver.mjs`, under `sandbox-exec` with no network
and no other programs: 27 cases, three runs in a row, over a fake lock manager,
BroadcastChannel and disk and the real owned data route on a temporary folder.
The closing, sleeping and waiting cases run with and without Web Locks. On
lane/draft-safety the rule doesn't exist, so every case but the 409 itself fails
at that. `check-draft-safety` has 16 cases with rule 7's.
