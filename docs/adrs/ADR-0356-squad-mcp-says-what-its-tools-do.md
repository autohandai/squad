# ADR-0356: The Squad MCP says what its tools do, answers briefly and waits well

2026-12-26

## Context

A review of the Squad MCP server from a connected client's side found:

- `set_model` always failed, though the bridge had been able to change a
  member's engine since the phone could (ADR-0291).
- Three ways to send and two ways to wait, with descriptions that did not say
  which to choose. A channel answer was only posted if somebody waited for it.
- Most tools had no annotations, and the shared management tools were all marked
  destructive unless read-only, so adding a member read like deleting one.
- An outside client could not give a member a task or see what waited for the
  person.
- Replies were large. Measured on the owner's squad (22 members, 110 memories),
  in characters as sent, with default arguments:

  | Tool | Before | After |
  | --- | --- | --- |
  | `list_memories` | 72,511 | 9,560 |
  | `list_routines` | 18,973 | 2,591 |
  | `list_members` | 11,675 | 6,438 |
  | `list_artifacts` | 7,229 | 4,417 |

- The default wait was 60 seconds, the point where many clients give up.

## Decision

- `set_model` changes engine, model and effort through the same revision-checked
  route as the phone. `list_models` gives the exact ids.
- Every old tool name stays. `wait_for_reply` takes any receipt; sending tools
  return the exact waiting call; descriptions say when to use which. Channel
  answers are posted by the bridge, whether or not a client waits.
- One list, `tool-safety.mjs`, says whether each operator and member tool reads,
  adds or changes, and whether it reaches outside Squad. An unlisted tool is
  announced as destructive and fails two checks.
- `assign_task`, `list_tasks`, `get_task`, and `list_pending_approvals`, which
  only reads. **Approvals are answered in Squad only.** A connected client is
  often itself an agent, and one that could answer would approve its own work.
- Lists return short rows with totals; `detail: "full"` keeps the old shape.
  Results are sent as compact JSON.
- Waits default to 45 seconds and send MCP progress when the client asks.

## Consequences

- A client that reads `text`, `members` or `runs` in full from `list_memories` or
  `list_routines` still gets them while the answer is under 20,000 characters
  (changed 2026-12-27; it first had to pass `detail: "full"`). Above that it gets
  short rows and a note saying how to ask, so a very large library still breaks
  an app that never asks. Also,
  `ownership` moved from each member row to the top of `list_members`. The
  copy inside the Autohand CLI keeps its older shape until it is refreshed.
- Annotations are hints. A client may ignore them; Squad's own rules still
  decide what is allowed.
- The number of tools was not cut (the owner's choice): 84, about 60,700
  characters of definitions, which some clients load on every turn.
- `list_pending_approvals` could not see folder requests, handoffs, workflow
  steps or memory proposals. Fixed; see the second amendment below.
- Progress is sent over stdio only.
- Changing engine drops a pinned executable path, as it already did in the app.

## Amendment, 2026-12-27: two of these tools were refused for apps with a token

`set_model` and `assign_task` worked in every check and would have failed on a
Mac running the installed app. An app's token may only reach the routes listed
in `owner-gate.mjs` (ADR-0305), and neither route was added. The checks start
the bridge in development mode, which has no such list. `check-owner-gate`
does compare the list with the tools, but it is not part of CI, and it could
not see `set_model` at all, because that tool built its path in a variable.

Both routes are now listed. The comparison also runs in `check-control-plane`,
which CI runs, and it fails when a tool writes to a path it doesn't spell out.

## Amendment, 2026-12-27: every kind of approval is listed

This record said only the Squad window holds folder requests, handoffs,
workflow steps and memory proposals. That was half wrong. Memory proposals and
workflow runs were already on the bridge, and nobody had looked. Folder
requests and handoffs really are in the window's own storage, so the window now
leaves a copy at `/api/window-approvals` whenever its lists change. The tool
reads all four.

The copy is as old as the window's last change. With Squad closed it shows what
was waiting when it closed. Two windows with different storage (the app and a
paired browser) overwrite each other's copy; the last one to change wins. A
member can't write it, and neither can an app's token.
