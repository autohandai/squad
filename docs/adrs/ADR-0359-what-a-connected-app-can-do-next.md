# ADR-0359: What a connected app can do beyond asking and reading

Status: accepted, 2026-12-27, by the owner, who picked all ten from a list.

## Context

ADR-0356 gave outside apps (Claude, an editor, any MCP client) ways to assign
work and read lists. Ten gaps were left: an app could create a task but not
correct it, read the library but not add to it, and had to keep asking whether
anything had happened. Each section below is one of them, built in its own
commit. `scripts/check-control-plane-apps.mjs` runs each against a real bridge
with offline fixture engines.

## Decisions

### Correct, move and cancel tasks

`update_task`, `reassign_task` and `cancel_task`. The queue holds the words a
member will read, so correcting a waiting task cancels its queue entry and
adds a new one. It therefore goes behind the member's other waiting work. Work
already under way is never stopped by a correction unless the app says so.
Cancelling keeps the task, marked blocked with the reason; only the person
deletes.

The queue used to return an existing entry for a task id whatever its state,
so a task queued again silently got its cancelled entry back. Cancelled
entries no longer count. The late "finished" event of the old entry is ignored
too; without that it marked the moved task blocked.

### Add and correct memories

`add_memory` and `update_memory`. What an app saves is marked "A connected
app", not "You", so the person can tell which lines they wrote. Correcting one
needs the text the app last read, and is refused if it changed since. The
library's own rules stay: no secrets, and entries collected from files are
edited in the file. Deleting and sharing are left to the person.

### Usage and limits

`get_usage` puts plan limits, reset times and each member's tokens in one
answer, and marks engines at 80% or more. The number is a judgement: late
enough not to warn all week, early enough to finish a long task. The switch
that hides usage in chats does not apply, because it exists to stop Squad
reading usage on its own; here somebody asked. Only Claude Code and Codex
report limits, so other engines answer `null`, not "fine".

### Review file changes

`get_changes` returns files and a diff. A reply thread works in its own copy
(ADR-0346), so there the diff is exactly that member's work. Everywhere else
members edit the project folder itself, and Git can't say who typed a line; the
answer says "uncommitted changes, whoever made them" and doesn't pretend. Only
the member's own saved folders can be asked for. Files that usually hold
secrets (`.env`, keys, credentials) are named and their contents left out, on
top of the redaction every answer gets.

### Send files and images

`attach_file` stores a file and returns an id; `message_member` and
`assign_task` take those ids. Two steps, so a model never repeats a file's
contents. Most apps can only name a path, so a path is allowed, read with the
person's own rights by the MCP process. That is the risky part: an app that was
misled could ask for a key and have a member read it back. So a path must be a
normal file under the home or temporary folder, after links are followed, with
no hidden folder on the way, not in Library, and not a name that usually holds
secrets.

### Workflows and recipes

`run_workflow` and `run_recipe`, with lists for both and `get_workflow_run` to
follow one. An app can start a workflow, never approve its steps: a gated step
still waits for the person. Request steps show their method but not their
address or headers, which often carry a token. Recipes are the saved ones; the
built-in starters live in the window and their fields mean nothing outside it.

### Hear about events

`wait_for_events` holds one call until work finishes or something needs the
person, then returns with a cursor to continue from. A held call was chosen
over a push because it works in every MCP client; most ignore notifications
they didn't ask for. Clients that support resource subscriptions get a push as
well (below). The feed keeps the last 500 events in memory. After a restart,
or when more happened, it answers `missed: true` instead of pretending nothing
was lost. A chat reply reached the feed twice, as its queue entry and as its
run; the run is dropped. A secret request says only that one is needed.

### Resources and prompts

Members, channels, artifacts, approvals and tasks are MCP resources, read as
Markdown; common requests and saved recipes are prompts. They exist for people:
a resource is what someone picks from an app's attach menu, a prompt from its
slash menu. Prompts tell the model which tools to use; they do nothing alone.
Approvals and tasks can be subscribed to. All subscriptions of a connection
share one held call to the event feed, and it stops with the last of them.

### Read-only and per-member connections

Every connected app got every tool, deleting and resetting included. The
person now chooses when connecting an app: everything, give work, or read
only; and all members or some. The choice is stored with the token and the
broker enforces it, whatever the app's MCP server says. The MCP server uses it
to offer only the tools that would work, and shows a limited app only its
members. A write that names no member, or reaches several, is refused to an app
limited to some: posting in channels, running workflows, saving a memory
everyone reads. Where only a record knows its member (a task, a run), the
broker reads the record first.

Connections made before this keep everything they had. Taking access away
without telling the person would break their app with no visible reason.

### Tool groups

98 definitions are 71,202 characters, and some apps load them on every turn. An
app can now load `chat`, `tasks` or `admin`, chosen when connecting it or in
its own config. Chat alone is 15,519 characters, tasks 14,991. Everything that
isn't talking or working falls in `admin` by rule, so a new tool can't be in
no group. The config can narrow the saved choice, never widen it.

## Consequences

- Files a member changed before being stopped stay changed.
- Members act on the library, so a careless or misled app can mislead them. The
  mark, and the person's delete button, are the only guards.
- `get_usage` starts the engine's own program to read its limits, at most once a
  minute.
- A direct chat's changes are not told apart from the person's own edits in the
  same folder. Changes already committed are not listed.
- A file in the person's Documents can be attached by any app they connected
  with writing allowed. That is what the feature is for, and why read-only
  connections don't have it.
- A workflow set to run from the window starts its steps only while Squad is
  open. The answer says so.
- Events are not stored on disk. An app that was away catches up with
  `list_tasks` and `list_pending_approvals`.
- Which resources and prompts people see depends on their app; many show only
  tools.
- **Reading is limited in the app, not on the computer.** Any program running as
  the person can still read Squad's local API and files (ADR-0305). A per-member
  connection stops an app from being shown others, and stops its writes; it is
  not a wall against a hostile program. On Windows and Linux, which have no
  owner key yet, such a program can also write by leaving its token out.
- Access is chosen once. To change it, remove the connection and make another.
- All tools stay the default, so an app that never chooses still loads 71,202
  characters: 14 more tools than before, about 10,500 characters.
