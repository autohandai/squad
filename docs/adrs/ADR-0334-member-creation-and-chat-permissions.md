# ADR-0334 — Apply the member’s saved permissions on every chat surface

## Evidence

Operator creation explicitly set the lowest tool rung and restricted execution. On the running Mac, Nadia’s saved mode was unrestricted. The engine configuration builder could nevertheless write prompt rules for that mode. An agent-less phone turn could also retain an earlier engine configuration. The test in `scripts/check-permissions.mjs` reproduced the prompt rule for an autonomous member. Two members in `scripts/check-mobile-host.mjs` receive the same question and the fixture engine identifies their distinct personality instructions.

## Decision

Owner-created members start with the edit-files tool set, Act on its own and allowed connected MCP tools. Explicit imports can choose a narrower level. A member creating another member passes its own identity to the operator route, which reads its saved permissions. The configured blocked list and managed service grants still apply. A repeat MCP creation reads or provisions the same member’s mailbox on the eligible account. A mail outage can delay confirmation after the member was saved.

Use the current member configuration for a paired turn. Translate ordinary Ask rules to allowed tools in autonomous mode. Include the authored personality in each Autohand SDK turn as well as its starting context. Verify settings and retries with `scripts/check-control-plane.mjs` and the generated engine configuration with `scripts/check-permissions.mjs`.

An owner-typed direct message can add an existing directory under the user’s home in autonomous mode. Exclude folders appearing only in pasted prose. A pasted single path can be named directly. Resolve symlinks, honor the folder limit and sensitive paths, and use a revision-checked profile edit before launching the engine. The paired-host test names a directory containing spaces, then reads the grant back from the shared member profile.

## Consequences

Existing members keep their configured levels. Automatic folder grants are persistent and can be removed in the member profile. A bare folder name without a path, a missing directory or an outside-home directory requires a separate selection. A concurrent profile edit may require a retry. The engine determines wording after receiving the member’s instructions.

## Profile continuity in 0.1.28

Editing instructions used a reduced registration object. In
`scripts/check-profile-continuity.mjs` the workspace became `undefined`.
A project-only import also left the launcher without its working folder.
Preserve fields outside the edit, including permissions and runtime choices.
Use the first project for a missing import workspace and respect an explicit
clear. The fixture exercises both directions and keeps a restricted import
restricted. An owner can choose another folder when project order gives the
wrong default.

Render a generated greeting from the current profile. Leave authored
messages alone. Resolve old skill objects and strings to the same display
name and retain their origin when the member learns a skill. The browser
handoff fixture loads the old forms. This avoids rewriting past transcripts,
so a manually written mention of an old folder remains as written.
