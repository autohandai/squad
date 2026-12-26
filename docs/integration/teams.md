# Teams — integration note

Managed members also receive `squad_member_data`, `squad_member_files` and
`squad_export_member`. The authenticated active turn determines the member;
there is no member-ID or ownership override argument. These reuse the owned
repository and backup writer. The export result identifies the person's
download in Squad without issuing an operator context, account switch or
organization-wide backup permission. Ending the turn revokes these tools with
its other managed MCP capabilities. See [portable backups](backups.md).

Share team…, Import team, presets and the member menu follow ADR-0106.
New team builds in the background from an objective (ADR-0118). Ready-made
teams and individual specialists come from [Marketplace](marketplace.md)
(ADR-0339). Published teams include a lead, specialists and a channel.
The description suggests schedules and connections for the owner to set up.

| File | Role |
| --- | --- |
| `src/lib/teams.js` | Pure: the team file allowlist, limits, `buildTeamFile`, `validateTeamFile`, `planImport`, `presetTemplate`. |
| `src/lib/secret-scan.js` | Pure: `redactSecrets`, `redactDeep`, `containsSecret`. Shared by bridge and browser. |
| `src/lib/member-menus.js` | Pure: `pinPatch`, `hidePatch`, `orderMembers`, `hiddenMembers`, `markUnreadReadAt`, `duplicateCreationStash`. |
| `server/teams/package.mjs` | Bridge: reads member skill text and notes, channels and workflows; writes imported skills, presets, channels, workflows. |
| `server/teams/validate.mjs` | Bridge: `parseTeamUpload` → validated document or a `TeamFileError` with status. |
| `server/routes/teams.route.mjs` | The routes below. |
| `src/components/members/MemberMenu.jsx` | The one member menu. |
| `src/components/members/HiddenMembersGroup.jsx` | The directory's collapsed Hidden group. |
| `src/components/teams/TeamMenu.jsx` | Directory header overflow: Share team…, Import team…. |
| `src/components/teams/ShareTeamDialog.jsx` | Share team / Share as preset dialog. |
| `src/components/teams/ImportTeamDialog.jsx` | Pick, review, add, report. |
| `src/lib/team-builder.js` | Pure: `proposeTeam`, `updateProposal`, `proposalProblems`, `teamDocumentFromProposal`, the build record (`createTeamBuild`, `patchBuild`, `patchBuildMember`, `resumeBuilds`, `pendingBuildMembers`, `buildProgress`, `buildFinishedEvent`, `buildMemberDraft`). |
| `services/squad-api/marketplace-seeds/{crew,teams}.json` | Marketplace specialists and the teams that reference their slugs. |
| `src/components/teams/NewTeamDialog.jsx` | Objective → proposal → Add team. |
| `src/components/teams/TeamBuildRows.jsx` | The directory rows for members being prepared. |
| `src/components/teams/CreateMenu.jsx` | The sidebar's "+": New member and New team…. |
| `scripts/check-team-builder.mjs` | `bun run check:team-builder` (in the `ci` chain after `check:teams`). |
| `scripts/check-team-builder-browser.mjs` | `bun run check:team-builder:browser`: New team, Marketplace suggestions and the preparing rows in headless Chrome, with screenshots under `.codex-artifacts/lanes/team-builder/`. |
| `scripts/check-team-proposals-browser.mjs` | `bun run check:team-proposals:browser`: actual managed MCP proposal, saved-run recovery, channel/thread rendering, persistent decisions and explicit creation through the existing team importer, with an isolated controlled engine. |
| `src/components/ui/checkbox.jsx` | shadcn checkbox, written from the registry source. |
| `scripts/check-teams.mjs` | `bun run check:teams` (in the `ci` chain). |

## Routes

`POST /api/teams/design` accepts `{ objective, channelName, workspace,
existingNames }` and returns a runtime-validated `{ proposal, source: "model",
runId }` for 1–8 specialists (ADR-0142). This channel path uses the whole
objective and known skill catalog, not the New team dialog's keyword kits.
It designs only; the existing provisioner prepares the members.

Channel setup uses `POST /api/channels/:id/goal` (`objective`, `owner`,
optional `resume`), `GET/PUT .../goal/build` (the resumable build snapshot),
and `POST .../goal/progress` (`owner`, `status`, `memberIds` when ready).
The bridge stores `channel-team-builds.json`, claims one owner, retains the
original goal/thread and prepared member ids, and rejects late results from
another owner. Ready queues each first turn and its loading message before
execution; the bridge saves actual replies even without a browser. Restart
marks unfinished turns interrupted instead of replaying their side effects.

| Route | Body → answer |
| --- | --- |
| `POST /api/teams/export` | `{ team, description?, lead?, members: [{ id, name, role, description, instructions, brainCard, avatar, employeeType, skills, harness }], include: { skills: "all" \| [names], channels, workflows, notes, routines } }` → `{ document, filename, summary, skipped, redacted }`. Nothing written. The selected members' routines (`routines.json`) travel by member name unless `include.routines` is false. |
| `POST /api/teams/presets/export` | `{ member, presetName, description, skills: [names], notes }` → same shape, `document.kind === "preset"`. |
| `POST /api/teams/import/plan` | `{ document \| text, existingMemberNames }` → `{ plan, warnings, document }`. Nothing created. 400/413 with one sentence when refused. |
| `POST /api/teams/import` | `{ document \| text, existingMemberNames, memberIds: { [memberKey]: id }, choices: { channels, workflows, skills, presets, routines, connectors }, timeZone }` → `201 { members: [{ key, name, draft }], channels, workflows, routines: [{ id, title, memberId, enabled: false }], connectors: { added, kept }, skills: { added, kept }, presets: { added, kept }, dropped, warnings }`. Channels and workflows are whole or absent; "Nothing was added: …" on failure. Routines are created afterwards through `POST /api/routines` on the same bridge (paused, `timeZone` filling a schedule that names none); a routine that fails is listed under `dropped` and the channel stays. Connectors are saved off through the connector store with empty header and env values; one whose name exists is kept. |
| `GET /api/teams/presets` | `{ presets: [{ id, key, source, packageName, addedAt, preset }] }` |
| `DELETE /api/teams/presets/:id` | `{ id }`, 404 when gone. |

Bridge context: `ctx.agentsDir` (read-only; `<agentsDir>/<id>/skills`,
`<agentsDir>/<id>/profile/MEMORY.md`). `server/skills/local.mjs` takes
`squadStateDir` and adds `<squadStateDir>/skills` as a local skill root;
`server.mjs` passes it in both calls. `server/routes/workflows.route.mjs`
exports `importWorkflows(ctx, channelId, inputs)` (always `enabled: false`,
no runs) and `removeChannelWorkflows(ctx, channelId)`.

State files: `<squad state>/presets.json`, `<squad state>/skills/<name>/SKILL.md`.

## Members through Squad MCP

The managed `autohand-squad` server supplies the same operations on every
engine (ADR-0134). `squad_teach({ text, recipients?, request_id? })` saves a
shared lesson and creates real teammate deliveries. `recipients` is an array
of names or ids; omit it for everyone else. Do not call it `to`: Autohand's
path authorization interprets that argument as a string file destination.
`squad_replies` collects actual answers. Receipts distinguish saved memory,
queued/running deliveries and replies. Recipients return their final text;
Squad delivers it automatically, and rejects recursive messages to a waiting
ancestor. Ordinary independent messages still use `squad_message`.

`squad_schedule` creates an enabled Automation for a requested job by
default. Its optional `mode: "propose"` records a suggestion. Saved Ask/Block
permissions remain authoritative. The Automation editor's drafting call is
bound to draft-only mode and never starts a schedule before Save (ADR-0138).

Model discovery and configured fallbacks use the same member-scoped server
(ADR-0155). `squad_models({})` lists connected engines and the member's saved
configuration. `squad_models({ engine, provider? })` returns that engine's
reported model IDs and display names without sending a prompt.

`squad_set_fallbacks({ fallbacks: [{ engine, model?, provider?, effort? }] })`
replaces the member's ordered list, up to four choices. It requires **Let this
member manage fallbacks** in Model settings; the tool cannot enable that
permission or change the primary. Provider applies to Autohand choices.
Models must come from discovery, and engines must already be connected.
Independent catalog checks run concurrently. The final serialized write
rechecks the person's opt-in and preserves any concurrent primary edits.
An applied profile receipt includes the saved revision, so the UI reflects
the change. The external `squad mcp` control plane retains its separate,
limited tool set; these operations belong to managed member work.

The app reads `GET /api/harnesses/models?id=<engine>&provider=<provider>`
(optional workspace, executablePath and `refresh=1`) for the same catalog.
`GET /api/members/:id/model-routing` returns configuration and local recovery
health; `POST .../model-routing/reset` clears its cooldown. Human edits use
the existing channel-access profile patch with `modelRouting: { version: 1,
fallbacks: [{ harness: { id, model?, effort? }, provider? }],
allowAgentChanges: false }`. These remain local bridge routes.

## Collective memory (ADR-0156)

The existing managed server also exposes:

| Tool | Arguments and behavior |
| --- | --- |
| `squad_search_memory` | `{ query, limit?: 1..20 }` searches authorized collected memories using exact words plus local TurboVec text features. |
| `squad_memory_graph` | `{ query?, similarity? }` returns bounded memory excerpts and saved links; computed similarity links are explicitly derived. |
| `squad_read_memory` | `{ id }` returns one complete source record when visible. |
| `squad_share_memory` | `{ id, teammate_id, revoke? }` adds/removes an explicit grant for a memory the actor owns/authored. No message is sent. |
| `squad_relate_memories` | `{ from, to, relation: references|supports|contradicts, evidence }` saves a typed link between visible endpoints; actor must own/author `from`. |
| `squad_organize_memory` | `{ id, groupId?, title?, kind?, tags? }` curates an owned memory without changing its source or visibility. |

`squad_recall` reads the same collection. Search/recall/graph responses have a
total excerpt budget and `hasMore`; follow an ID with `squad_read_memory` for
full text. Existing remember/update/forget operate on canonical team records.
Imported source content is read-only. Identity and project are derived from
the per-work credential, never caller arguments. Private memories require
ownership or an explicit grant; project access uses the current workspace.
The person's all-member graph is not the graph an individual agent receives.

The local app uses `GET/POST /api/memory`, `GET/PATCH/DELETE /api/memory/:id`,
`PATCH /api/memory/:id/metadata`, `POST /api/memory/:id/share`,
`POST /api/memory/links`, `DELETE /api/memory/links/:id`,
`POST /api/memory/groups`, `DELETE /api/memory/groups/:id`,
`GET/PATCH /api/memory/settings` and `POST /api/memory/reindex`.
List accepts query, owner, kind, scope, group, tag, offset, limit and similarity.
Settings select team/member/profile/isolated-CLI sources, explicit shared
Markdown folders and member colors. Folder collection never edits originals.
Library metadata lives in `<squad state>/memory/library.json`; the vector cache
is a derived sibling under `memory/vectors`. These additions are local and do
not change the separate cloud-sync upload contract.

The packaged Rust daemon implements a private NDJSON worker mode:
`autohand-squad-daemon --memory-index --index-dir <path>`. Requests include an
`id` and `op` of `sync` (documents `{id,text}`), `search` (query, allowedIds,
limit) or `status`. Empty/missing allowlists yield no search hits. Responses
echo `id`, `success`, and `data` or `error`. The bridge owns visibility; the
worker never resolves paths or grants from an agent tool. TurboVec 1.1.2 uses
1536-dimensional normalized lexical token/bigram features and four-bit
quantization, with no embedding network request.

Run `RUSTUP_TOOLCHAIN=1.93.1 bun run check:memory` locally with Rust >=1.92 and
Chrome installed. The command builds the native daemon and verifies library,
MCP and browser paths. CI runs native library checks after the runtime build
on each target; Linux also runs the browser check. Release checks use the
freshly compiled release executable before packaging.

## Team file additions (ADR-0118)

Version 1 of the format gains three optional parts, all rebuilt through the
allowlist like the rest:

- `team.description` (one line) and `team.lead` (a member name in the file).
- `routines`: `[{ member, title, instructions, schedule: { kind, time, timeZone?, days | day | month | everyMinutes | date | cron }, maxRunMinutes? }]`.
  Always paused on import; a time zone is optional and the importer's fills it.
- `connectors`: `[{ name, kind: "url" | "stdio" | "builtin", note?, url?, transport?, headers?: [names], command?, args?, env?: [names] }]`.
  Names and addresses only: a key, token, header value or env value is refused
  as an unknown field. Saved off on import; `builtin` names the Web research row.

## The team build (browser)

`addTeam(document, { trusted, source })` in `src/App.jsx` validates the
document, asks the bridge for the plan (names made unique against the squad
and the members still being prepared), turns each member into the draft
`createAgent` takes (`buildMemberDraft`: skills on for the app's own
proposals, off for imported files, which also
get the Ask ladder level), and records a build under
`autohandSquad.v1.teamBuilds`. `runTeamBuild` then prepares the members one
at a time through `createAgent` (the New member path, provisioning included),
calls `POST /api/teams/import` with `memberIds` for the channel, routines
and connectors, and raises `team.built` through `POST /api/events`. A reload
marks an in-flight build interrupted; Retry resumes from the first member
that is not ready, or from the bridge step when every member is.

## App.jsx wiring (done in this lane)

- Imports: the five components, `member-menus` helpers, `presetTemplate`.
- State: `sharePreset`, `shareTeamOpen`, `importTeamOpen`, `teamPresets`
  (loaded from `GET /api/teams/presets`, refreshed after an import),
  `presetTemplates`.
- Handlers after `inboxReplies`: `pinMember`, `hideMember` (through
  `updateAgent`), `markMemberUnread(id, { leave })`, `markMemberRead`
  (through `setAgentReads`), `duplicateMember` (writes the ADR-0077 draft
  record and navigates to `/squad-members/new?workspace=…`).
- `renderMemberMenu(agent, context)` renders `MemberMenu` for the sidebar
  (`context: "sidebar"`) and the chat header (`"chat"`, passed to
  `Conversation` as `menu`).
- `SidebarContent` hands `orderMembers(visibleAgents)` to `WorkspaceSidebar`.
- `SquadDirectoryPage` gets `unreadCountByAgent, onPin, onHide, onMarkUnread,
  onMarkRead, canMarkUnread, onDuplicate, onSharePreset, onShareTeam,
  onImportTeam`; `SquadMemberRow` renders `MemberMenu`; the Hidden group
  sits under the list; `TeamMenu` sits beside New member.
- `CreateAgent` gets `presets={presetTemplates}` and lists them first.
- `createAgent(draft, { ladderLevel })` applies that ladder level's
  permission preset; the import dialog passes `"suggest-commands"`.
- Both dialogs mount beside the member delete dialog; `onImported` reloads
  channels, workflows and presets.

## Direct member management through managed MCP

The agent-facing server and operator server advertise contract version
`2.5.0`. Existing self-profile, shared/private/project memory and scheduling
tools remain available. Agents can additionally call:

| Tool | Purpose |
| --- | --- |
| `squad_create_member` | Save an owned member with a stable creation request ID, profile, selected skill packages and initial profile memories. |
| `squad_get_member_profile` | Read a target member’s saved fields and revision. |
| `squad_update_member_profile` | Patch name, role, description/responsibilities, instructions and personality. |
| `squad_set_member_workspace` | Replace a saved member’s primary and explicit additional-folder list for future work. Every folder must already be assigned to both actor and target; needs saved management consent. |
| `squad_list_skills` | Discover catalog skill package IDs for the target’s workspace before assignment. |
| `squad_set_member_skills` | Assign validated catalog package IDs. |
| `squad_set_member_memories` | Replace profile memory texts, preserving other memory scopes and files. |
| `squad_list_routines` | Inspect saved schedules and their states, optionally by member. |
| `squad_create_routine` | Create a target member’s routine; disabled unless explicitly enabled. |
| `squad_update_routine` | Edit or pause/resume a saved routine without changing its owner. |
| `squad_list_group_chats` | List private groups the acting member belongs to. |
| `squad_get_group_chat` | Read one of that member's private groups; use its ID with channel message/thread tools. |
| `squad_set_member_permissions` | Set a member's level (`ask_first`, `play_it_safe`, `act_on_its_own`), Manage the team and connectors, as its Permissions menu does; the run policy follows the level. Granting more than the actor has asks the person even with Manage the team on (ADR-0317). |
| `squad_create_group_chat` | Create a genuine private group of 2–30 existing members, including the actor; optional `request_id` supports safe replay. |
| `squad_convert_group_chat` | Convert an assigned group into an explicitly public/private channel, preserving history, ID and members. |
| `squad_delete_group_chat` | Delete an assigned group and its history; refuses a converted channel. |

These reuse operator routes and canonical storage, within the executing
member’s current Squad. Their Built-in tool rules default to Ask first.
Group list/read default to Allow with membership filtering; group mutations
default to Ask first. A member with Manage the team (ADR-0265) runs all of
these, plus `squad_create_channel`, without asking; a saved Block still
refuses (ADR-0317). The actor is derived from the work credential, never
from tool arguments. Operator connections can manage all groups in the
selected owner. See [the group contract](control-plane.md#private-groups-contract-v21-adr-0203).
Squad shows the exact operation in the existing question card; Allow once
applies only that operation. The live question stays for 15 seconds, below the
smallest supported harness transport budget. After that, or when nobody is
watching the reply, the change waits in **Inbox** for seven days (ADR-0357):
the tool returns `waiting_for_person` with a `request_id`, and `squad_requests`
shows the answer. Allow once there runs the same tool through the same checks,
so a block, a stale revision or a wider grant still refuses it. Reads are not
queued. Unattended work cannot approve itself. A saved Allow rule permits direct
management; Block refuses it. Current policy and active turn are rechecked
before transport, including workspace-specific overrides. The entire operation,
including consent and preflight reads, has a 24-second deadline; a timed-out
read cannot continue to a later write. Inspect saved state after a lost write
acknowledgement before retrying.

For example, `squad_create_member({request_id:"qa-specialist-1",name:"Eva",
role:"QA engineer",responsibilities:"Own release acceptance.",
memories:["Check the actual packaged app."]})` returns the saved ID. Use that
ID with the target-member tools. A managed creation inherits an assigned work
folder when available, otherwise it saves without one; it never turns an
unassigned runtime folder into a grant. An explicit folder must already be
assigned to the acting member.
Its execution settings use the same connected-engine defaults as operator
creation: a ready primary plus up to four eligible fallback engines, each with
its own default model and reasoning. An explicit `engine` is preserved; the
acting member's engine is not silently copied. Saved choices are returned by
`squad_get_member_profile` and remain editable in the app's Model settings.
It does not copy broad execution permissions, launch an engine, create Git
or enable a routine. Use `squad_propose_team` when the person should review
a roster together before creating it.

### Message waits

`squad_message.wait_seconds` accepts integers from 0 through 600, including
60. It requests a budget; it does not extend the harness MCP deadline.
Actual waiting remains capped at 50 seconds and at 25 seconds for Autohand.
The receipt reports `requestedWaitSeconds` and `effectiveWaitSeconds`. A
zero budget sends immediately. Queued work continues and `squad_replies`
collects a late answer once; do not resend merely because it is still working.
A stable `request_id` deduplicates an intentional retry. Negative, fractional,
string and above-600 budgets are rejected before delivery.
