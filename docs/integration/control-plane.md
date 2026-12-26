# Control plane: stdio MCP server over the bridge (ADR-0109)

Lets Autohand Code and other MCP clients coordinate this Squad: select
members, exchange direct messages, read Library, post to channels, and manage
independent runs/goals, member profiles, folder grants, skills and routines. The server uses existing bridge routes. This is the
person's operator connection; the [managed member MCP](teams.md) has a separate
identity and permissions and is supplied to each Squad agent automatically.

The [native phone companion](mobile-companion.md) uses the same canonical member,
conversation, task and queue records. Its `delegate` command calls the same
assignment operation as managed MCP's `squad_assign_task`, with a stable phone
receipt and the person's identity. Phone protocol/capability discovery is
separate from MCP server/tool version discovery; pairing does not grant OS access.

Module files:

- `server/control-plane/mcp-server.mjs` — stdio entry point (JSON-RPC 2.0,
  newline and Content-Length framing, `initialize`, `ping`, `tools/list`,
  `tools/call`, `notifications/cancelled`).
- `server/control-plane/control-plane.mjs` — pure: tool schemas, argument
  validation, loopback check, secret redaction, outcome mapping, framing codec.
- `server/control-plane/runtime.mjs` — reusable bridge client, tool handlers,
  RPC dispatch and stdio transport; bundled by Autohand Code.
- `server/control-plane/management.mjs` — operator management schemas and handlers,
  bundled with the runtime by Autohand Code.
- `scripts/check-control-plane.mjs` — Node check (`bun run check:control-plane`).
- `daemon/src/cli.rs` — `squad mcp` execs the bundled Node on the entry.

## Registering it

From a source checkout:

```json
{
  "mcpServers": {
    "autohand-squad": {
      "command": "node",
      "args": ["/absolute/path/to/autohandSWE/server/control-plane/mcp-server.mjs", "--bridge", "http://127.0.0.1:19821"]
    }
  }
}
```

`bun run mcp` runs the same entry. With the installed app, use the sidecar so
the bundled Node and the staged runtime are resolved for you:

```json
{
  "mcpServers": {
    "autohand-squad": {
      "command": "/Applications/Autohand Squad.app/Contents/MacOS/squad",
      "args": ["mcp"]
    }
  }
}
```

`squad mcp --web-port 19821` or `squad mcp --bridge http://127.0.0.1:19821`
pins the bridge; `--server-path` points at another runtime's `server.mjs`.
`AUTOHAND_SQUAD_BRIDGE_URL` is honoured by the Node entry when `--bridge` is
absent. Claude Desktop reads `claude_desktop_config.json`; Cursor reads
`.cursor/mcp.json` with the same `mcpServers` shape.

The bridge must be running (open Autohand Squad, or `squad serve`). Without
it `initialize` still succeeds and every tool returns a tool error that says
the bridge did not answer.

## Tools

The operator server has 98 tools. Which one to use (ADR-0356):

| You want to | Use | Then |
| --- | --- | --- |
| Talk to a member | `message_member` | `wait_for_reply` |
| Give a member work | `assign_task` | `wait_for_reply`, or `get_task` later |
| Post in a channel, with or without asking members to answer | `send_channel_message` | `wait_for_reply`, or `get_messages` |
| Start separate work outside the chat | `send_message` | `wait_for_reply` |

`message_member`, `assign_task` and `send_message` return `wait_with`, the
exact call that waits for the answer. `wait_for_message` and `send_message`
to a channel keep working for existing integrations.

Every tool carries MCP annotations (`readOnlyHint`, `destructiveHint`,
`openWorldHint`) from one list, `server/control-plane/tool-safety.mjs`, so a
client can stop asking before a read and keep asking before a deletion. An
unlisted tool is announced as destructive and fails the checks.

### What a connection may do

Chosen in Settings › Access when the app is connected, stored with its token,
enforced by the broker (`server/ownership/mcp-scope.mjs`):

| Access | May |
| --- | --- |
| Everything | all the tools |
| Give work | read, message members, assign and correct tasks, run automations, workflows and recipes, add memories |
| Read only | read |

A connection can also be limited to some members. `GET /api/ownership/mcp-scope`
with the app's token answers with what it may do; `tools/list` offers only that.

### Load fewer tools

All definitions together are about 71,000 characters, which some apps load on
every turn. Choose groups when connecting the app, or name them in its config
with `"env": { "AUTOHAND_SQUAD_MCP_TOOLS": "chat,tasks" }`:

| Group | Tools | Characters |
| --- | --- | --- |
| `chat` | 22 | about 15,500 |
| `tasks` | 22 | about 15,000 |
| `admin` | 61 | about 46,000 |

Some tools, such as `list_members` and `wait_for_reply`, are in more than one.
The config can only narrow what the connection may load.

### Resources and prompts

People attach these from their app's own menu, without a tool call:
`squad://members/<id>`, `squad://channels/<id>`, `squad://artifacts/<id>`,
`squad://approvals` and `squad://tasks`. An app that supports subscriptions can
subscribe to the last two and gets `notifications/resources/updated`. Prompts
are `ask_member`, `give_task`, `review_changes`, `squad_status` and every saved
recipe as `recipe:<id>`.

Lists return `total` and `hasMore`. `list_memories` and `list_routines` answer in
full while that is under 20,000 characters, and with short rows and a `shortened`
note above it. `detail: "full"` or `"summary"` always gives that one.

`wait_for_reply` waits 45 seconds unless told otherwise, because many clients
drop a call at 60. A client that sends `_meta.progressToken` gets
`notifications/progress` about every five seconds and can wait up to ten
minutes. `timed-out` means the work goes on: call again with the same ids.

Autohand Code includes this operator MCP at runtime under `autohand-squad`.
With the next CLI release, `/squad` opens an agent picker, `/message <text>`
sends to the selected agent, and `/message squad <agent-id> <text>` addresses
one explicitly. `/squad history` reads replies and `/squad queue` shows
delivery state. `/message team <name> <text>` addresses a local CLI teammate;
`/squad clear` clears the desktop recipient. Outside an interactive session:

```sh
autohand squad agents
autohand squad message kai "Please review the latest changes"
autohand squad history kai
autohand squad mcp
```

The CLI discovers the local bridge from `AUTOHAND_SQUAD_BRIDGE_URL`, then
`$AUTOHAND_SQUAD_HOME/web-server.json` (default `~/.autohand/squad`), then
`http://127.0.0.1:19821`. It does not launch/install the app during MCP startup.
`/squad app` explicitly opens or installs it. Bare, offline and no-daemon CLI
sessions do not add the built-in connection; `mcp.enabled: false` disables it,
and `AUTOHAND_DISABLE_SQUAD=1` opts out of the built-in server only. A managed
Squad member retains its existing identity-scoped MCP and never receives this
operator connection.

| Tool | Arguments | What it does on the bridge |
| --- | --- | --- |
| `list_members` | `query?` | `GET /api/status/snapshot` (the app's `web-status.json` mirror: id, name, role, status), `GET /api/members/presence`, plus the harness and workspace of the member's latest run or goal from `GET /api/runs` and `GET /api/goals`. |
| `list_channels` | — | `GET /api/channels`: id, name, visibility, members, projects, thread and message counts. |
| `get_messages` | `channel_id`, `thread_id?`, `limit?`, `before?` or `member_id`, `limit?`, `before?` | Channel: threads and messages from channel state, oldest first, newest `limit` (max 200). Member: run/goal summaries; use `get_conversation` for the transcript. |
| `search` | `query`, `types?`, `limit?` | `GET /api/search`. |
| `create_member` | `request_id`, `name`, `role`, profile fields, `responsibilities?`, `skills?`, `memories?`, `workspace?`, `engine?` | Save an owned member without starting work. Retries reuse one member; conflicting reuse returns 409. Responsibilities aliases description. |
| `create_channel` | `name`, `visibility?`, `member_ids?`, `section?` | `POST /api/channels`; the app reloads channel state on the bridge's `changed` event. |
| `send_message` | `text`, `channel_id?`, `thread_id?`, `member_id?`, `workspace?`, `mode?`, `author?` | Channel: appends a user message (and a thread when `thread_id` is absent) through `PUT /api/channels/sync`; with `member_id` also starts `POST /api/runs` with the channel context. Member only: `POST /api/runs` (`mode: "run"`) or `POST /api/chat` with `mode: "goal"`. Returns `run_id` or `goal_id`. |
| `wait_for_reply` | `run_id`, `goal_id`, or `member_id` with `message_id`; `timeout_ms?` (default 45000, ≤ 600000), `tail_lines?` (≤ 60) | Polls the run, goal or queue every 400 ms, then every second after ten. Outcomes: `settled`, `needs-you`, `failed`, `timed-out`. A settled or failed channel run posts its reply into the thread. |
| `interrupt` | exactly one of `run_id`, `goal_id`, `member_id` | `POST /api/runs/:id/stop`, `POST /api/goals/:id/pause`, or `POST /api/members/:id/stop`. |
| `set_model` | `member_id`, `engine?`, `model?`, `effort?`, `expected_revision?` | `PUT /api/control-plane/members/:id/runtime`. Omitted fields stay; a new engine starts on its default model. Used from the next turn. Refuses a model the engine doesn't report, a stale revision and a member on another computer. |
| `list_models` | `engine?`, `query?` | `GET /api/harnesses`, or that engine's reported models from `GET /api/harnesses/models`. Runs no model. |
| `assign_task` | `member_id`, `title`, `detail?`, `request_id`, `attachment_ids?` | `POST /api/work/assign`: saves the task as the person's and queues it once. A member's process gets 403 and uses `squad_assign_task`. |
| `list_tasks` | `member_id?`, `status?`, `limit?`, `offset?` | `GET /api/work`, unfinished tasks unless a status is given. |
| `get_task` | `task_id` | `GET /api/work/:id`: detail, outcome and history. |
| `list_pending_approvals` | `member_id?` | Reads what waits for the person: permissions, questions, requested changes, proposed routines and channels, suggested teammates, folder requests, handoffs, workflow steps, memory proposals, and that a secret or payment is needed (never its value). It cannot answer them. Folder requests and handoffs come from the Squad window's last report. |
| `message_member` | `member_id`, `text`, `workspace?`, `attachment_ids?` | Queue a direct conversation turn via `POST /api/queues/:member/items`. Returns `message_id`, workspace and pause state immediately. Reuses saved work/profile workspace; rejects unknown recipients. |
| `get_conversation` | `member_id`, `limit?` (≤60 turns), `since?` | Read direct-message transcript from bridge history, including app and CLI turns. `since` filters a conversation boundary; archived chat files are not read. |
| `get_member_queue` | `member_id`, `limit?` (≤200 items) | Read durable receipts, replies, failures and queue pause state. |
| `wait_for_message` | `member_id`, `message_id`, `timeout_ms?` (default 20000, ≤ 600000) | Wait for `settled`, `failed`, `needs-you` or `timed-out`. A timeout or cancelled wait retains the message. Repeat the wait with the same receipt; do not resend it. |
| `list_artifacts` | `member_id?`, `query?`, `limit?` (default 20, ≤100), `offset?` | Find published artifact metadata in Library. |
| `get_artifact` | `artifact_id` | Read published metadata and local preview/download links; does not execute content or read arbitrary files. |
| `list_memories` | `member_id?`, `query?`, `limit?` (default 20, ≤100), `offset?`, `detail?` | Search the person's knowledge library, optionally by owner. |
| `read_memory` | `memory_id` | Read one knowledge-library entry; no editing/sharing/deletion. |
| `update_task` | `task_id`, `title?`, `detail?`, `stop_current_work?` | `POST /api/work/:id/revise`: corrects the task and queues it again. 409 while the member works on it, unless told to stop. |
| `reassign_task` | `task_id`, `member_id`, `stop_current_work?` | `POST /api/work/:id/reassign`: moves the task to another member, history included. |
| `cancel_task` | `task_id`, `reason?` | `POST /api/work/:id/cancel`: stops it and keeps it in the plan as blocked, with the reason. |
| `add_memory` | `text`, `scope?`, `member_id?`, `workspace?`, `tags?` | `POST /api/memory`: saves to the shared library, marked as from a connected app. Secrets are refused. |
| `update_memory` | `memory_id`, `text`, `expected_text` | `PATCH /api/memory/:id`: corrects the wording; refused if it changed since it was read. |
| `get_usage` | `member_id?` | `GET /api/harnesses/usage` and `/api/analytics`: plan limits, resets, and tokens per member over 30 days. |
| `get_changes` | `member_id`, `thread_id?`, `folder?`, `file?` | `GET /api/git/changes`, or a reply thread's `/changes`: files and a diff up to 120,000 characters. Files that usually hold secrets are named, not shown. |
| `attach_file` | `path`, or `name` with `text` or `content_base64` | `POST /api/attachments`. Returns `attachment_id` for `attachment_ids` of `message_member` and `assign_task`. |
| `list_workflows` | `channel_id?` | `GET /api/workflows`: steps, trigger, on or off, latest run. |
| `run_workflow` | `workflow_id`, `message?` | `POST /api/channels/:id/workflows/:id/run`. Approval steps still wait for the person. |
| `get_workflow_run` | `run_id` | `GET /api/workflows/runs/:runId`. |
| `list_recipes` | `query?` | `GET /api/recipes`: saved recipes. Built-in starters are part of the window and not listed. |
| `run_recipe` | `recipe_id`, `member_id?`, `details?` | Sends the recipe with `message_member`. |
| `wait_for_events` | `cursor?`, `member_id?`, `kinds?`, `timeout_ms?` | `GET /api/squad-events`: finished work and what needs the person since a cursor, held until something happens. |

| `get_member_profile` | `member_id` | Read saved profile, revision, projects, skills, permissions and supported ability IDs. |
| `get_member_computer_use` | `member_id` | Read an existing member's saved grant and OS readiness. Returns `enabled` and `requires_native_confirmation`; never grants access or requests OS permission. |
| `revoke_member_computer_use` | `member_id` | Revoke the saved grant, stop its verification recording and deny later connected tool calls. Other members and running non-computer work remain unchanged. Enabling is available only through explicit native confirmation in Squad. |
| `set_member_memories` | `member_id`, `memories`, `expected_revision?` | Replace only profile memory texts (empty clears); preserve other memory scopes and files. |
| `update_member_profile` | `member_id`, `expected_revision?`, `name?`, `role?`, `description?`, `instructions?`, `personality?` | Patch the canonical profile; stale revisions return 409. |
| `set_member_abilities` | `member_id`, `expected_revision?`, `capabilities?`, `tool_policies?`, `workspace?` | Patch specific `{id, mode}` policies (`allow`, `ask`, `block`), optionally in a workspace override. Other policies and safety guards are preserved. |
| `set_member_workspace` | `member_id`, `workspace`, `directories`, `expected_revision?` | Replace the saved primary and complete additional-folder list together. Explicit `[]` clears extras; every folder must already exist. Revision-checked, no folder creation, Git initialization or file deletion. Use the member’s execution computer. |
| `add_member_directory` / `remove_member_directory` | `member_id`, `path`, `expected_revision?` | Grant/revoke an extra project folder for later turns. Existing folders inside the physical home only; no deleting files or removing the primary workspace. |
| `list_skills` | `member_id`, `query?`, `offset?` | Discover local and registry packages for the saved workspace, including qualified IDs. |
| `set_member_skills` | `member_id`, `skill_ids`, `expected_revision?` | Replace selections; empty clears. Existing engine preparation installs/pins them on the next turn. |
| `get_channel` / `update_channel` | `channel_id`, plus update `name?`, `purpose?`, `section?` | Read or patch channel settings without replacing history or membership. |
| `delete_channel` | `channel_id`, `confirm_delete: true` | Delete a channel and its saved messages/threads after the person's explicit instruction; refuses a genuine group. Members and their direct chats remain. |
| `get_notification_preferences` | none | Read the selected owner's personal notification defaults and overrides. |
| `set_notification_defaults` | `mode` (`all`/`mentions`/`muted`) | Change the inherited channel/group default; keep explicit overrides. |
| `set_channel_notifications` | `channel_id`, `mode?` (`all`/`mentions`/`muted`/`default`), `hidden?` | Save an existing conversation's personal override or sidebar visibility. At least one field is required; never changes membership or dispatches work. |
| `set_channel_members` | `channel_id`, `add?`, `remove?` | Atomically add/remove existing member IDs; dispatches no work. |
| `list_channel_threads` | `channel_id`, `limit?` (≤100) | Read newest saved threads. |
| `list_group_chats` | none | List genuine private groups, distinct from channels. |
| `get_group_chat` | `group_id` | Read a private group and its saved members. |
| `create_group_chat` | `name`, `member_ids` (2–20 distinct), `request_id?` | Create a persistent private group; dispatches no work. |
| `convert_group_chat` | `group_id`, `visibility` (`public`/`private`), `name?`, `request_id?` | Convert to a channel, retaining ID, members, messages and threads. |
| `delete_group_chat` | `group_id` | Delete the group and history; refuses if it is already a channel. |
| `send_channel_message` | `channel_id`, `text`, `thread_id?`, `member_ids?` | Save a threaded message; dispatch only explicitly selected channel members. Omitted recipients means post only. Returns per-member run receipts/errors. |
| `list_routines` / `get_routine` | `member_id?` / `routine_id` | Read saved schedules and run history. |
| `preview_routine` | `schedule` | Validate and preview up to three occurrences without saving. |
| `create_routine` | `member_id`, `title`, `instructions`, `schedule`, `workspace?`, `enabled?`, `max_run_minutes?` | Save disabled by default. Explicit `enabled:true` schedules it; does not run immediately. |
| `update_routine` | `routine_id`, fields from create except member | Patch saved settings; `enabled:false` pauses future scheduling, without stopping current work. |
| `run_routine` | `routine_id` | Explicit manual run with saved settings; refuses overlap. Read completion in `get_routine`. |

Member management requires the updated Squad bridge. An older running app
returns an upgrade instruction; MCP never installs, restarts or upgrades it.
The operator can change policy settings, but cannot grant macOS permissions,
change engine login, bypass proposal approval or disable safety guards.
Personal notification tools are operator-only: the managed agent connection
cannot mute the person's alerts or hide their conversations.

Read `get_member_profile` before editing. An explicit `expected_revision`
protects a decision based on that read. When omitted, MCP reads the current
revision just before the patch and rejects a concurrent change. Folder grants
are canonical member projects, passed through each engine's existing directory
mechanism (`--add-dir` on fresh CLI turns; Codex resume uses sandbox config).
Current work keeps its existing settings. Removing a grant never deletes files.
Skills receipts confirm selection, not successful installation; installation
happens during the next engine preparation using the existing pinned packages.

For example, create a group with `create_group_chat({name:"Release review",
member_ids:["kai","iris"]})`, then use its returned channel ID with
`send_channel_message({channel_id:"…",text:"Review the release",
member_ids:["kai","iris"]})`. Keep the returned thread and per-member run IDs.
Replies are saved by the bridge even if the client disconnects; use
`get_messages` for the thread and `wait_for_reply` for each run. Retrying a send
creates a new prompt and new runs; inspect receipts before resending. Partial
recipient failures are returned individually. Channel threads reuse their own
saved context and do not replace members' direct-message conversations.

Schedules require `kind` and an explicit IANA `timeZone`. Supported kinds and
fields follow the existing routine scheduler: `once` (`date`, `time`),
`weekdays` (`days` 0–6, `time`), `interval` (`everyMinutes`, optional
`startDate`/`startTime`), `monthly` (`day` 1–31 or `"last"`, `time`), `yearly`
(`month`, `day`, `time`), and `cron` (`cron`). Preview before enabling.
Example: `{kind:"weekdays",days:[1,2,3,4,5],time:"09:00",
timeZone:"Pacific/Auckland"}`. A disabled routine can still be run manually
with `run_routine`; manual execution is distinct from enabling its schedule.

Messages wait behind current work and preserve paused queues. They use the
member's current saved harness and restrictions; the connection does not send
an engine, permission override or API key with the message. The receipt means
accepted into the durable queue, not that the agent has replied. If a send
loses its response, inspect the member queue before retrying: sending is not
automatically retried or deduplicated.

Outcome mapping. Runs: `completed` → `settled`, unless a channel action is
`proposed` → `needs-you`; `stopped` and `failed` → `failed` with the reason
(last stderr line, redacted). Goals: `completed` → `settled`; `paused` and
`blocked` → `needs-you`; `failed` and `cancelled` → `failed`.

Workspaces. A run needs a project folder. When `workspace` is omitted the
member's last bridge-owned workspace is reused; a member the bridge has never
run gets an error naming the missing field. `list_members` shows
`lastWorkspace` for this.

Errors. Argument problems (unknown fields, bounds, missing required fields)
are JSON-RPC `-32602`. Bridge refusals and the documented
not-available model tool come back as tool results with `isError: true` and a
JSON body `{ error, code?, status? }`.

## Safety and data scope

The operator connection binds to the verified actor and selected personal/team
Squad on its first request. An account or unexpected context change requires
reconnection; it never falls back to an older bridge or a machine-wide roster.
`select_squad_owner` explicitly selects another authorized owner for the same
person and renews this client's lease.

| Ownership and data tool | Result |
| --- | --- |
| `get_squad_context` | Verified actor, selected owner and entitlement |
| `list_squad_owners` | Personal Squad and existing Autohand team accounts |
| `select_squad_owner` | Explicit same-person scope selection |
| `get_member_data` | Portable profile, memories, conversations, routines and skills |
| `get_member_files` | Managed file inventory |
| `get_member_memories` | Saved memory entries and document inventory |
| `export_member` | One member's JSON/YAML download receipt |
| `export_squad` | Selected owner's whole-Squad JSON/YAML download receipt |
| `prepare_squad_import` | Verify JSON/YAML text up to 8 MiB and return an actor-private preview; use Settings/HTTP for larger files |
| `restore_squad` | Confirm replacement into the exact selected owner using a reviewed source ID and stable request ID |
| `reset_squad_data` | Confirm an empty selected dataset, preserving the earlier dataset separately |
| `get_squad_data_operation` | Read the initiating actor's durable operation receipt |
| `restart_squad_data` | Acknowledge a committed import/reset revision and admit its private runtime |
| `list_cloud_backups` | Explicitly list retained snapshots for the selected personal/team owner |
| `save_cloud_backup` | Upload a local export receipt, handle reviewed cloud conflicts and retain a verified complete snapshot |
| `get_cloud_backup_operation` | Read this actor’s private cloud progress and conflict revisions |
| `download_cloud_backup` | Exact JSON/YAML local download receipt, including read-only teams |
| `prepare_cloud_restore` | Same verified import preview, sourced from a retained cloud snapshot |
| `remove_cloud_backup` | Confirm removal of a retained plan; live agents, blobs and local backups stay |
| `reconnect_cloud_backups` | Explicitly replace this actor/owner’s cached cloud session |

Exact backup bytes live in the downloadable document, outside MCP text
redaction. Download URLs expire with the local context. Exclusions are
reported: runtime credentials, provider sessions, native/MCP capabilities and
external checkout contents are not copied. Profile presets remain separate.
Current read-only team members can browse/export; they cannot execute or edit.

Import/reset require `destination_owner` matching the selected owner and
`confirm_replace: true`. The MCP schema and handler both enforce confirmation.
The bridge keeps source checksums internal so generic secret redaction cannot
corrupt a digest required by the next call. Explicit successful publication
rebinds this client only to the same actor/owner's new dataset; an unrelated
account switch still requires reconnecting. A lost response may require
reconnecting and calling `get_squad_context`/`get_squad_data_operation` before
`restart_squad_data`. Never retry an import with a different request ID.
Managed agent tools cannot perform these operator data transactions.
Restart here acknowledges data recovery; shutdown, upgrade and OS restart
remain outside MCP. See [the local transaction contract](backups.md).

Cloud save requires the exact `destination_owner`, `confirm_upload: true` and
a stable request ID/local backup ID. Conflicting cloud records require
`confirm_replace_cloud: true` and reviewed `{key,remote_revision}` entries. The
MCP handler fetches hashes internally; it never asks a caller to copy a string
that may have been redacted. Cloud removal requires the exact destination owner
and `confirm_remove: true`; this narrowly scoped backup-plan action does not
expose channel/member deletion or credential values.

- Loopback only: `--bridge` and `AUTOHAND_SQUAD_BRIDGE_URL` must name
  `127.0.0.1`, `localhost` or `::1`; anything else exits with code 2 before
  any request is made. No bearer tokens, no remote mode.
- Never exposed: approvals and proposal decisions, channel or member
  deletion, provider keys and settings, harness logins, computer-use grants
  and sessions, shutdown and upgrade.
- Redaction: replies, log tails and failure reasons pass through
  `redactSecrets` (vendor `sk-`/`pk-` keys, GitHub and Slack tokens, AWS
  access keys, JWTs, bearer headers, `key=value` secrets, long bare hex or
  base64 runs). Paths survive. Tool output strings are redacted, including
  channel bodies (capped at 4,000 characters), transcripts and library reads.
- Bounded reads: 200 messages per `get_messages`, 100 search hits, 60 tail
  lines, 10 minutes per wait.
- Roster and history: canonical selected-owner profiles determine membership;
  presence and run history only supplement those rows. Direct-message turns
  are available through `get_conversation`; `get_member_data` and backups also
  include saved current/archived conversations. Management tools create and
  edit members within the selected writable scope.

## Packaging

`scripts/stage-desktop.mjs` and `scripts/package-squad-portable.mjs` copy
`server/` whole and now assert `server/control-plane/mcp-server.mjs` is
present, so the installed app and the portable archive can run `squad mcp`.
Ownership/backup support also packages `@autohand/squad-portable` and its
pinned YAML/Zod dependencies. See [portable backups](backups.md).

## Member management contract v2

Both MCP initialize responses report server version `2.6.0`. This versions the
tool contract independently of the app release and portable backup schema.
Clients receive this value as `serverInfo.version` on every new connection;
`protocolVersion` separately identifies the negotiated MCP wire protocol.
Neither is an automatic update notification. The current stdio processes keep
a fixed tool catalog, do not advertise `tools.listChanged`, and do not emit
`notifications/tools/list_changed`. Restart/reconnect the MCP process after
upgrading Squad and reload `tools/list` before using newly added tools.
A client must compare saved/current versions itself to display an upgrade notice.
See the MCP [connection lifecycle](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)
and [tool-change notifications](https://modelcontextprotocol.io/specification/2025-11-25/server/tools#list-changed-notification).

`create_member` is now a real operation
rather than a placeholder, and requires `request_id`, `name` and `role`.

Created members belong to the connection’s currently selected owner. They
start with restrictive tool/capability policies and no work is dispatched.
An omitted workspace saves no folder grant and creates no default folder.
An explicit engine ID must exist in the harness catalog; credentials and arbitrary
executables cannot be supplied. Skill IDs are validated against the catalog;
selection is not evidence of installation. `responsibilities` is an alias of
`description`; supplying both is rejected.

`memories` is at most 100 texts of at most 500 characters, saved as member
profile memories. It does not overwrite team/project memory, conversation
history, collected documents or files. Credentials are refused in these texts.
Use profile revisions to reject stale edits. Creation request IDs persist in
the owned registry: a retry cannot overwrite later profile changes, revive a
deleted member or recreate work. No Git repository or engine is initialized
by member creation.

## Private groups (contract v2.1, ADR-0203)

`kind: "group"` distinguishes a genuine group from `kind: "channel"`.
Groups are always private. Existing private channels remain channels; this
upgrade does not reinterpret or migrate earlier conversations. Use the group
ID as `channel_id` with the existing message and thread tools. Creation does
not post a message or dispatch an engine.

Supply a stable `request_id` when retrying creation or conversion. Replays
return the existing record without overwriting later edits; conflicting
payloads and deleted records are rejected. Conversion requires an explicit
visibility choice and preserves the same ID, exact history and roster.
Publishing a public channel intentionally exposes its earlier group history
to other members of the selected Squad. Group-delete refuses a converted
channel; delete that through the ordinary channel action instead.

The app uses `GET/POST /api/group-chats`, `GET/DELETE /api/group-chats/:id`
and `POST /api/group-chats/:id/convert` with camelCase `memberIds` and
`requestId`. The existing owner context fence applies to every request.
Managed MCP additionally derives the actor from its work credential: only
groups the member belongs to can be listed, read, converted or deleted;
creation must include that member. Missing and inaccessible group IDs share
one refusal. Mutations reuse current Ask/Allow/Block management permissions.
Never copy an operator credential into an agent's MCP configuration.

Groups use the existing serialized channel store and tombstones. Legacy
snapshot clients may update compatible fields but cannot erase omitted
groups, strip their kind, revive deletions or reverse a conversion from a
stale cached copy. A lifecycle-aware client retains the server's conversion
metadata when mirroring records. Explicit REST actions, rather than snapshot
omission, own group deletion and conversion.

Run `bun run check:group-chats`, `bun run check:group-chats:browser`,
`bun run check:control-plane` and `bun run check:team` for owned HTTP,
rendered app and both real stdio transport checks. Controlled engine fixtures
prove dispatch/contract behavior; they do not prove live vendor availability.

With no `engine`, creation prefers the ready default engine, otherwise the
first connected ready engine. It saves up to four other connected engines as
ordered fallbacks, using each engine's configured default model and reasoning.
Fetch-on-use/uninstalled ACP entries and engines requiring setup are excluded
from automatic choices. An explicit primary is retained, including its setup
requirement. If no alternative is connected, the receipt explains that no
automatic fallback is available; creation never installs or signs into one.
`get_member_profile` and creation receipts expose `harness` and `modelRouting`.
Users can edit/remove the saved choices in the app's Model settings. Replay
returns the saved routing and never recomputes it after discovery changes.

## Work-folder replacement (contract 2.4)

`set_member_workspace` and managed `squad_set_member_workspace` share
`PATCH /api/control-plane/members/:id/workspace` with
`{ workspace, directories, expectedRevision }`. `directories` is required and
is the complete additional-folder list, not a delta. Use add/remove directory
for a single operator grant change. The app's setup guide uses this same edit.

The primary comes from the saved member, not its most recent ad-hoc run. All
paths are validated before one profile revision changes. Existing files and
other profile fields remain intact; active work keeps its captured context and
later work uses the saved folders. A physically equivalent alias keeps the
existing saved locator so workspace-specific permission keys stay effective.
Reviewing a Git subfolder does not widen it to the repository root. A missing folder is refused before any
creation helper runs. The existing default-folder endpoint separately requires
explicit person-owned consent.

Choose the member's execution computer: a remotely assigned member is refused
here rather than given a path on the wrong machine. Registry errors do not
silently turn it into local execution. Managed members also require their
saved Ask/Allow/Block policy, and every requested folder must already be assigned
to both the acting and target members, even after Allow once or in Allow mode. Broader folder
grants belong to the person's operator connection or app.

A stale `expected_revision` returns 409. After a lost acknowledgement, read the
profile and compare it before proposing another write; do not silently replace
the expected revision and overwrite an intervening edit. Older window snapshots
cannot restore an earlier primary folder or revoke the saved folder list.
