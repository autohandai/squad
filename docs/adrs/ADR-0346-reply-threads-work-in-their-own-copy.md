# ADR-0346: Reply threads work in their own copy of the project

Date: 2026-12-23. Status: Accepted. Amends ADR-0140.

## Context and evidence

ADR-0140 let one member work in several reply threads at once and recorded
the limit: "Shared files remain shared". Two threads editing one file wrote
over each other, and over whatever the person had open. Codync, compared in
December 2026, gives each thread a git worktree. The owner asked for the same
here, with Zit (getzit.org) as the default and not only worktrees.

What Zit 0.1.2 was observed to do, in throwaway repositories:

- `zit materialise` makes a workspace in about 0.06 s for a tiny repository.
  It starts from a commit, so uncommitted edits are missing unless Squad
  gives it a commit that holds them. Ignored files are never included.
- `zit record` leaves the workspace's `HEAD` on Zit's own commit. When the
  workspace started from a snapshot, that commit's history contains the
  person's uncommitted edits, and a push from there would publish them.
- `zit accept` moves `refs/zit/current`, not the person's files; reaching a
  branch needs `zit export`.
- It does not run on Windows, and Git LFS is untested (getzit.org/limits).

The CLI's own `--zit` can't be used: it is refused with `--mode rpc`, which
is how Squad runs Autohand Code, and it would not cover Codex or Claude Code.

## Decision

**Squad makes the copy, for every engine.** `server/thread-folders.mjs`
snapshots the project folder as it is, uncommitted and untracked files
included, through a temporary index. Zit makes a workspace from the snapshot;
`git worktree` does when Zit is missing, fails, or the project uses LFS. The
copy's `HEAD` is then set to the person's own commit, and again after every
`zit record`, so the copy reads like their folder and a push from it can't
carry the snapshot. If the member made a branch, it stays on it.

**The member is prepared for its saved folder; only the engine's folder
changes.** `ensureAgentRuntime` writes the run's folder into the member's
profile and config, and permissions are kept per folder. Passing the copy as
the workspace would have moved the member there for good and dropped its
folder rules. `inThreadCopy` swaps the folder after that step, and maps the
member's other folders inside the project, so the project folder itself is
not handed to the engine.

**The person accepts.** Accept is a three-way merge into the folder as it is
at that moment, applied as uncommitted edits: what a thread's work looked
like before this change. It is all or nothing. It never commits, stages or
moves a branch. Landing by itself when checks pass was the alternative; it
was not chosen because most projects declare no checks and the person may be
editing the same folder. Zit's `accept` is not used, because moving
`refs/zit/current` would change a graph the person may be using themselves.
The thread's changes are recorded in Zit while they wait, so `zit status` and
`zit diff` show them, and removed from it once accepted or discarded.

**A later turn starts from the newest folder** when that merges cleanly. When
it doesn't, the copy is left as it was; Accept reports the clash, and the
person can ask the member to resolve it. Only then are conflict markers
written, in the copy.

**Dependencies are cloned, not linked.** `node_modules` and virtual
environments are cloned where the disk shares blocks (APFS, btrfs, XFS). A
link would let a thread change the person's own packages, and packages inside
a monorepo would resolve back to the project folder. Elsewhere they are left
out and the member is told. Small `.env`-style files are copied.

**Projects that can't have a copy work as before**, in the folder, and the
thread says why: no Git, no commits, submodules, a sparse checkout, an
unfinished merge, a Git project covering the whole home folder, more than
256 MB or 20,000 untracked files, or under 1 GB of free disk. Settings › Chat
turns copies off. Changes already waiting stay in their copy either way.

## What was run

- `check-thread-folders.mjs`, real git and Zit 0.1.2, once per engine: the
  person's HEAD, branch, refs, index and status are unchanged by a copy;
  Accept with concurrent edits, two threads, binary and executable files,
  deletions, clashes, a deleted copy rebuilt, Discard leaving no refs.
- `check-thread-copies.mjs`, the real bridge with stand-in engines, with Zit
  and with `--worktree`: two threads at once, the saved profile and config
  unchanged, restart, Codex, the setting off, a folder without Git.
  `--browser` covers the review, Discard and Accept in the thread sheet.
  It found one race: for a moment a finished thread looked idle with no
  changes, and deleting it then would have lost the work. The reply and an
  "unmeasured" mark are now saved together, and deletion waits for it.
- Running the other checks showed that three of them use this repository as a
  member's project, so their threads left `refs/squad/threads/*` and stale
  worktree entries in it. The bridge now never makes a copy of the repository
  a check runs from (`insideCheckWorkspace`, always false in the app).
- CI runs `check:thread-copies`. Its runners have no Zit, so there both
  scripts cover worktrees; `check:thread-copies:zit` is run where Zit is
  installed.
- On a clone of this repository with its 25,000-file `node_modules`: the
  first turn's copy took 2.0–2.1 s with Zit and 3.7 s with a worktree (one
  run), later turns 0.14–0.48 s, Accept 0.25 s.

The first version took 7.9 s. `cp -c` clones file by file (3.7 s of it);
macOS's `clonefile` on the whole folder took 0.7 s, but Node offers no call
for it, so it goes through `osascript`, with `cp` as the fallback. Node's
forced clone was also the first test for a disk that shares blocks. It always
fails on macOS (`ENOSYS`), so dependencies were silently left out until the
check caught it.

## Consequences and limits

- A thread's work no longer appears in the folder by itself. A person used to
  that must press Accept. The iPhone app has no Accept.
- The copy is not a security boundary. A member allowed to write outside its
  folder can still reach the project folder; it is told not to.
- Channel threads still share the folder. Several members work in one channel
  thread, so they would need one copy between them and a rule for who hands
  over; that is a separate decision. Teammates a member asks for help from a
  thread also work in the project folder and don't see its changes.
- Zit is not bundled. Squad uses the installed one, so a computer without it
  gets worktrees. Zit's symbol-level conflict checks are not used; clashes
  are found by text.
- A failed turn that had fallback engines used to be retried through the
  member's queue. For a turn in a copy that retry would have run in the
  project folder, so it is not made; a follow-up in the thread retries.
- Build output is not copied, so a thread may need to build first.
- Copies use disk for what differs. One with no changes is removed after
  three idle days, when Squad starts. One with changes is kept, and its
  thread can't be deleted, until they are accepted or discarded.
- Squad keeps `refs/squad/threads/*` in the project while a copy exists.
- No live model was used, and Windows and Linux were not run.
