# Suggested teammates

## Product specification

When a person repeatedly asks for the same kind of work, offer a specialist
if the squad has a gap. A coordinator can also recommend a specialist for
work outside the built-in categories. Leave the current conversation alone.
The person can review either suggestion later, see why it appeared and
choose exactly who joins.

For example, a coordinator reviews a pull request, inspects a second change
and checks a diff. If nobody has a code review role, **Inbox → Waiting on
you → Suggested teammates** offers a code reviewer. The row counts as one
decision. **Mark updates read** leaves it there. A member's own suggestion
shows their name and explanation instead of a count inferred from history.

## Review

- **Review teammate** opens a dialog with the reason, editable name, role
  and responsibilities. Closing the dialog keeps the suggestion pending.
- **Create member** saves the edited profile, refreshes the roster and opens
  the new chat. The member starts idle with **Ask me first**. Assign project
  folders, connectors, skills or routines separately.
- **Dismiss for 30 days** removes the row and suppresses matching roles
  across both sources. The same cooldown applies if a created member leaves.
- **Settings → Self-improvement → Suggest teammates** controls new suggestions
  from both sources. It starts on. Turning it off leaves existing decisions
  available. **Check now** runs the same local check immediately. The setting
  is independent of automatic skill and memory updates.

## Two sources, one review

The daemon's owner worker checks on startup, shortly after completed direct
chats and every 30 minutes. It runs even with the window closed. A burst of
completions shares a check. The worker considers the latest 200 run records.
Three distinct completed requests in the past 14 days qualify. Retries sharing
a request ID count once. The check reads the words marked by the bridge as
the person's own, removes recorded pastes and code fences, and skips channels,
routines, member messages, dry runs and requests to former members.

The local rules pair an action with a subject. They cover code review, test
automation, release notes, build failures, documentation, meetings, support
replies, competitor research, reports, invoice checks and localization.
They do not read project files, make a model call or store another copy of
the requests. The rules can miss an unfamiliar phrase or a requirement
implicit in a conversation.

A member in an active Squad MCP session can call `squad_suggest_teammate`
after checking `squad_team`. Supply the missing role, responsibility and
reason. A short name is optional.

```json
{
  "name": "Leila",
  "role": "Migration planner",
  "description": "Map dependencies and propose reversible steps for each migration.",
  "reason": "Each service upgrade has needed its own dependency review and rollback plan."
}
```

The server derives the proposer from the session and checks their current
tool policy, including workspace overrides. A member's recommendation can
describe work the local rules cannot classify. It is explicitly attributed
to the member. The ownership check, duplicate check and review limits apply
to both sources. Extra arguments such as permissions and workspace are
rejected. A result of `proposed` means the draft reached Inbox. Other
outcomes include `covered`, `already_considered` and `deferred`.

## Storage and service interface

The owner worker serializes checks and decisions in its dataset. It keeps
up to three pending suggestions and accepts at most one from a given member
per day. It compares normalized titles and known aliases with the active
roster. Pending member suggestions expire after 14 days or when the proposer
leaves. Activity suggestions retire when the work no longer qualifies.
A decision removes the explanation and keeps a short cooldown record.

The file is `teammate-suggestions.json` inside the owner's Squad state
directory. The existing owned event stream signals
`teammate.suggestions.changed` without carrying profile or request data.
A window fetches the latest snapshot under its current owner context.

| Owner request | Result |
| --- | --- |
| `GET /api/teammate-suggestions` | Enabled state, last check and pending rows |
| `PATCH /api/teammate-suggestions` | Save a boolean `enabled` |
| `POST /api/teammate-suggestions/scan` | Refresh eligible work when enabled |
| `POST /api/teammate-suggestions/:id/accept` | Create from the reviewed name, role and description |
| `POST /api/teammate-suggestions/:id/dismiss` | Suppress this role for 30 days |

The service reuses the creation request ID on retry. A second approval of
the same suggestion returns the saved member ID. See
[ADR-0345](../adrs/ADR-0345-teammate-suggestions.md) for the choices and checks.
