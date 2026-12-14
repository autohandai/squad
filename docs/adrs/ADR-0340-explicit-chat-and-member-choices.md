# ADR-0340 Preserve member choices across chat and permission changes

Accepted 2026-12-14. Updates ADR-0265 and ADR-0334.

## Context

New message could reuse a mounted recipient form when reopened on its own
route. The suggestions also kept a highlighted member after a selection.
Enter could therefore add a second person and turn the draft into a group.
The folder selector accepted an arbitrary path in its filter and could
include an unrelated active workspace. The quick menu presented connectors
as a switch and computer access as a link with a different interaction.

## Decision

Reset recipient state on an explicit New message action. Empty Enter opens
the selected chat. A second recipient needs a click, typed match or arrow
selection. Keep the normal prompt as the ordinary launch mode and keep
explicit goal commands. Present access, model and reasoning in the popover.

Derive selectable folders from the member’s projects and primary folder.
A requested working directory can select only a listed entry. Adding a
folder requires a separate picker and a successful saved profile change.

Use matching switches and Manage links. A new Chief of Staff requests
Computer Use by default and starts with Connectors enabled. A request has
no tool authority. The native grant remains authoritative and setup stays
visibly pending until confirmed. Quick enable requests observation. Control
remains a separate explicit permission. A recorded revocation supersedes
the default. Existing profiles keep their choices.

## Evidence and consequences

`check-group-chats-browser.mjs` exercises the reset, Enter after a single
selection and deliberate group creation. `check-member-workspace.mjs`
checks filtering, rejection of an unassigned path, failed saves and the
working directory in a launch request. The first Chief reload check failed
because the roster field allowlist discarded the preference. Preserving
it in registration and the bridge record fixed that. The member Computer
Use browser fixture exercises pending setup, cancellation, confirmation
and revocation after reload with simulated native replies. It cannot
verify OS permission prompts.

The picker now costs an extra explicit action to add a folder. Opening a
chat without an assigned folder requires choosing one. The two switches
look alike but keep separate authority. Connector settings never confer
computer access.
