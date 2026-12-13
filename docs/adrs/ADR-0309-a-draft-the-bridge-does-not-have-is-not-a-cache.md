# ADR-0309: A draft the bridge doesn't have is not a cache

Status: accepted, 2026-12-01. Amends ADR-0286.

## Context

ADR-0286 lets conversation history give way to memory when the window cache is
full, because "the bridge holds the real copy". That is not so once a
conversation save fails. `flushBrowserBackup` stops for good after its first
failure (another window saved first, a history over the route's 8 MiB, the
bridge refusing), and from then on the window's cache is the only place this
window's newer messages are kept, while the notice says "your local draft is
kept". With a full cache that copy was moved off disk or deleted, and a
reload or quit lost it. Reproduced on 709da4e with two storages over one disk
(`scripts/check-draft-safety.mjs`): a roster write evicted a preserved draft, a
preserved draft that couldn't be rewritten lost the copy it had, and one window
hitting the quota dropped another's conversations.

A failed save is not rare. Every window saves the whole history 750 ms after a
change, from the revision it last read, and messages reach the other windows by
BroadcastChannel. By reading, one message with two windows open makes both save
from the same revision and one gets 409 and stops. **Quick Chat is such a
window:** same process and default web data, same origin, the same `App` with
the same save effect; closing it hides it, so once opened it stays. It showed no
notice at all. (Read, not run in the app.)

## Decision

1. **`browserDraftRecovery` is never cache.** It is out of the evictable keys
   and its disk copy stays when a newer one doesn't fit.
2. **A failed save leaves a flag on disk,** one key per page load
   (`autohandSquad.v1.unsavedConversations.<id>`). While any exists, no window
   moves `messages` off disk, and a conversation that doesn't fit leaves the last
   one that did. Writing the flag makes room with channel history only.
3. **A dead window's flag is not aged out.** Time can't tell a dead window from a
   hidden one whose timers stopped, and an old flag only costs cache room. The
   next launch clears flags once the draft it found is on disk as the preserved
   draft, or there is nothing to keep; a window still running puts its own back
   (the `storage` event).
4. **The launch never sends a flagged draft.** With a flag, the text on disk can
   be older than the bridge's whatever revision another window wrote beside it,
   so it is preserved for the person, not saved over newer conversations. A
   draft too big to sit beside the conversations takes their place, being the
   same text. If it can't be preserved, the disk copy and the flag stay and this
   window works from memory.
5. **The notice says what is true.** On disk: "your local draft is kept". Only in
   memory: "Your newer messages are only in this window… Download them before
   you close or reload it.", with Download, worked out again as the cache fills,
   and shown in Quick Chat too. Backups downloads this window's draft and the
   preserved draft as two things; it used to offer the preserved one for both.

## Consequences

- With a draft protected, a full cache has less to give: rosters, channels or
  settings can be memory-only until the draft is dealt with, so a setting
  changed then may not survive a quit. Squad still opens.
- A message typed after the disk stopped fitting is still only in memory; the
  notice is the protection, not a guarantee.
- There is one preserved draft. A second one replaces the first, as before.
- Another window's ordinary save to `messages` can still replace the draft on
  disk with its own conversations; messages shared by BroadcastChannel are in
  both. Not changed here.
- A reload after a failed save now always asks the person to look at the
  preserved draft, where an unchanged revision used to send it by itself.
- Saving still stops for good at the first failure. That is the cause, below.

## Not built: making a 409 recoverable (design)

On 409, read the newer state, merge, save once more from its revision, and only
then stop. The merge is by member, then by message id, against the last state
this window saved or read (the base, kept in memory):

- **Added:** ids in either side and not in the base are kept. Order is by
  `startedAt`, then role and id, as `applySharedConversationEvent` sorts.
- **Edited on both sides:** the later `updatedAt` wins; a finished status never
  goes back to loading. Without clocks, keep the bridge's and this window's as a
  second message marked as a copy rather than choose silently.
- **Deleted:** in the base and missing on one side means deleted there, unless
  the other edited it since; then it is kept. Without a base (a fresh load) a
  missing id is never taken as a deletion. A reset or put-away conversation is a
  cutoff time per member, not many deletions, so cutoffs have to be in the saved
  state; today they are only in memory, which would bring old messages back.
- **Attachments and traces:** messages carry references; the files are on the
  bridge and are not merged. The longer trace for one id and one `updatedAt` is
  kept.
- **The 8 MiB limit:** merging makes it bigger. The route should take one
  member's changes since a revision, not every conversation, as channels do
  since ADR-0289; until then a history over the limit must say so instead of
  ending saving in silence.
- **Repeats:** at most three tries with jitter, then the flag and the notice.
  Two windows could also elect one to save (Web Locks), which removes most 409s
  and is the smaller first step.
- **To test:** two windows and one message; a deletion against an edit; a
  put-away against a late reply; a history at the limit.

Evidence: `node scripts/check-draft-safety.mjs`, run under `sandbox-exec` with no
network and no other programs. On 709da4e's `owned-storage.js` 13 of the 14 cases
then written failed: five at the loss itself, the rest because the flag, the
notice wording and the launch rule did not exist. Now 15 of 15. A fifteenth was
added for a mistake of the fix: making room later replaced newer words in memory
with the older kept copy. `check-owned-storage-quota` and `check-local-cache`
pass. **Not run:** the app, any browser, Quick Chat; the machine was overloaded.

## Update for 0.1.28

ADR-0338 passes the verified response into the window and retires the acknowledged browser mirror. The sole surviving draft still has priority over eviction.
