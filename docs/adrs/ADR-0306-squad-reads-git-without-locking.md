# ADR-0306: Squad reads git without taking its lock

Status: accepted, 2026-12-01.

## Context

Twice on 2026-12-01 the local-auth lane's checkout was left with a stale
`.git/worktrees/local-auth/index.lock` (0 bytes, no git process), which
blocked the next commit. The first guess was the check harness. The cause was
Squad itself: `server/app-info.mjs` runs `git -C <app folder> status` with a
5 s `spawnSync` timeout, and on a Mac with a load average around 214 that
status ran past 5 s, the timeout killed it, and the lock it takes to save a
refreshed index stayed behind.

The same pattern runs in the person's own repositories:
`server/member-files.mjs` runs `git status` in each member's work folder
after every turn (ADR-0287), and `server/git/status.mjs`, the workspace
summary and the context pack run `status`, `diff`, `log`, `rev-parse` and
`ls-files` there. Squad killed mid-call (a timeout, a quit, an update) could
leave the person's repository locked. Before this change, 11 git calls in
`server.mjs`, `server/` had neither `--no-optional-locks` nor
`GIT_OPTIONAL_LOCKS=0` (counted with the guard below on b2b599c's parent):
5 in `server.mjs`, 3 in `member-files.mjs`, and one each in
`git/status.mjs`, `workspace-git.mjs` and `app-info.mjs`. `daemon/` and
`src-tauri/` run no git.

## Decision

1. Every git call in `server.mjs`, `server/`, `daemon/` and `src-tauri/`
   passes `--no-optional-locks` (or runs with `GIT_OPTIONAL_LOCKS=0`). Git
   then skips only the optional index refresh; commands that must write
   (`init`, the pull request flow's commits) still take the locks they need.
2. `scripts/check-git-read-locks.mjs`, in `check:server`, fails on any git
   call without it, and is shown to catch one.
3. Check bridges run with `GIT_OPTIONAL_LOCKS=0` too (ADR-0302's hermetic
   environment), for any git a fixture or tool runs there.

## Consequences

- A status no longer saves the refreshed stat cache, so the next status in a
  large repository may again compare file contents where the cache would
  have skipped them. Slower repeated reads, traded for never locking.
- The guard is a text scan: a git call built some other way (a variable
  holding "git", a shell string) is not seen.
- Not covered: git that an engine or a member runs itself; Squad can't flag
  those.

Evidence: `node scripts/check-git-read-locks.mjs` on a 6,000-file
repository whose stat cache is stale, killed at 24 points between 2 and
140 ms, over four runs: a plain `git status` left `index.lock` behind 5 times
in 96 (1, 0, 2 and 2 per run); with `--no-optional-locks`, 0 in 96, and the
index was never written. Whether a kill lands in the lock's window is chance,
so the check doesn't require the plain case to leave one. Watching `.git` while each runs to completion, a plain status took
`index.lock` 5 of 5 times, a flagged one 0 of 5. The guard finds 0 unflagged
calls in 301 files, and 11 on the code before.
