# ADR-0361: Raising a member's level turns its tools on

Date: 2026-12-27. Status: accepted, amended by ADR-0365 (Play it safe is asked too).

## Context

Mara, set to "Act on its own", answered that a folder was out of reach and
"the shell and file tools are blocked here".

First diagnosis, wrong: the path was mistyped (`dar-web-cli`), so the folder
check found nothing to grant. True, but not the cause. Mara's saved
permissions had 109 tools on `block`, `read_file` and `run_command` included,
and `workspace.outside: block`, which also switches off the automatic folder
grant (`projectsForOwnerMessage`). A template or proposed member is made at
the "suggest" rank with those blocks. The Permissions menu, the profile page
and `set_member_permissions` changed only `permissionMode`, so the member's
level said one thing and its tools another. On the owner's Squad three of 25
members were in that state, 63 tools each.

## Decision

- Choosing Ask me first or Act on its own raises the tool rules to a working
  member's (`permissionsAtLevel`): the same rules a new member gets.
- Only rules still as they were made move up. The starting rank is the preset
  with the fewest differences; anything that differs from it is somebody's
  choice and stays. Nothing ever moves down.
- Members already in this state aren't changed silently, because that widens
  what they may do. The chat and the Permissions menu say how many tools are
  off, with Turn on.
- A member can't raise a teammate to tools it lacks itself; that asks the
  person (`grantsBeyond`).

## Evidence

`check-permission-policy.mjs` covers both starting ranks, a kept choice and
lowering. Run over the owner's saved members, it names exactly the three.

## Consequences

- A tool blocked on purpose that was also blocked in the starting preset
  can't be told apart, so it turns on when the level is raised. The Permissions
  page shows every tool and can block it again.
- Folder overrides aren't raised; the profile page does that per folder.
- "Play it safe" keeps the low rules, so a template member still starts
  unable to act until the person says so.
