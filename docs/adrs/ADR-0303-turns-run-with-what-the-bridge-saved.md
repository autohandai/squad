# ADR-0303: A turn runs with what the bridge saved, and who may call the local API

Status: accepted, 2026-12-01. The owner credential this record's threat model
calls for was decided separately: ADR-0305.
Builds on ADR-0301, whose "still possible" list named the turn gap, and
ADR-0302, whose hermetic checks these run under.

## Context

Squad's local API trusts two things: the request came over loopback, and it
carries the ownership context id. Any program on the Mac can read that id
from `GET /api/ownership/context`, so a member's shell tool, anything it
starts, another macOS user on the same machine, or any script can make every
call the person's window makes. ADR-0301 put a process-ancestry check
(`server/ownership/caller-process.mjs`) on the two routes that change a
member's settings, and wrote down that a detached process escapes it.

The turn routes had a plainer bug. A turn's request describes the member it
wants to run (`agent`: permissions, engine, folders, fallbacks, launch
policy), and the bridge believed the description whenever it claimed a
profile revision at least as new as the saved one. Tried on this lane's base
(model-security a77835b merged with hermetic-checks 0b28dad), with
`scripts/check-turn-authority.mjs` against a member saved as restricted, with
shell, file writes and the vault blocked and connectors off, 11 of 14 cases
failed:

- **From a process the member's own engine started** (the fixture engine
  spawns `node`, which reads the context id and POSTs `/api/chat`, as a shell
  tool would), the member ran `--unrestricted`, with `run_command` and
  `write_file` available.
- The same through `/api/chat`, `/api/chat/stream` and `/api/runs`.
- A request naming Codex ran on Codex instead of the saved Autohand Code; a
  Codex member saved at write access ran `danger-full-access`.
- A folder the member doesn't have ran (`--path` elsewhere), and the request's
  extra projects were added with `--add-dir`.
- A saved "Play it safe" launch policy became `--yes`.
- The vault's MCP server was handed to a member whose vault tools are blocked.
- **The bridge's own turns ignored per-folder permissions.** The window saves
  permissions per work folder (`permissions.workspaceOverrides[folder]`) and
  sends the merged result with each message, but a turn the bridge starts
  itself (`agentId` only: queue, routine, team message) read only the base. A
  member saved unrestricted with its folder restricted ran unrestricted there.
  This one had nothing to do with a hostile request.
- `/api/agents/provision` wrote the request's permissions into a saved
  member's config.

Three passed on the old code as well: the rule's unit case, a request that
narrows, and a member never saved on this computer (described by the request,
then and now).

Request bodies could also set the bridge's own bookkeeping fields, the ones
starting with `_`: `_channelActionContext` names which member a turn's channel
actions act as, `_teamDepth` bounds team messages, `_computerUseWorkId` keys a
Computer Use session.

## Decision

1. **The record decides what a turn may do.** In `withSavedMember`, the one
   function every turn passes (chat, stream, runs, goals, queue, routines,
   team messages, warm-up, provision, context preview, terminal), a member
   with a saved record runs with that record's permissions for the folder the
   turn works in, its engine, model assignment, fallbacks, skills, folders and
   launch policy (`server/turn-authority.mjs`).
2. **A request may only narrow.** Permission mode, each tool rule and
   capability mode are lowered to the request's if it is stricter; a tool the
   record doesn't allow stays out; the file guard and its paths add up;
   "all paths" and "all URLs" need both. The launch policy and Codex/Claude
   access are lowered the same way. A stricter unsaved change in the window
   applies to its next message; a wider one waits for its save.
3. **A turn may only work in the member's folders,** a channel's folders when
   the member is in that channel, or Squad's default folder. Anything else is
   refused with 409 before an engine starts: "Rua doesn't work in docs. Add
   the folder to Rua in Squad, then send again." 409 because the bridge to
   bridge proxy reads 403 as a bad token (ADR-0301). A turn another computer
   sends with a token this computer minted may pick its folder, since that
   token can already save the member.
4. **Per-folder permissions apply to every turn,** including the bridge's
   own, and a saved member's config is rewritten from its record on every
   turn even when the request described nothing.
5. **Turn request bodies never set `_` fields.** They are dropped at
   `/api/chat`, `/api/chat/stream`, `/api/runs`, `/api/chat/warm`,
   `/api/agents/provision`, `/api/context-pack`, `/api/terminal` and
   `POST /api/queues/:member/items`.

6. **Two decisions only the person makes are refused to a member's own
   processes,** with ADR-0301's caller trace: answering a member's permission
   prompt (`POST /api/chat/permission`) and granting Computer Use
   (`POST /api/computer-use/grant`). Before, a process the member's engine
   started could allow its own `run_command` prompt, and could read the
   native grant key from its 0600 file in Squad's state and give itself
   Computer Use control without the native dialog. Both reproduced on the
   code before this change (`check-person-decisions`, 2 of 4 failed; the
   person's own answer and the app's grant passed then and pass now).

## Consequences

- **A member never saved on this computer still runs as its request
  describes it,** and a turn still saves such a member, as before. Any local
  program can therefore create a new member with wide permissions and run
  it, or run the app's designer (`squad-designer`, never saved) with a
  description of its choosing. This is the general "any local program is the
  owner" problem, not a turn bug, and only the owner credential closes it.
- **Recipes and automations can no longer widen a member for one run.** A
  recipe whose permission level is wider than the member's saved launch
  policy now runs at the member's.
- **A widening made in the window waits for its save.** If the person widens
  a member and sends before the save lands, that message runs as before the
  change.
- **A member saved without some tool rules** (created through the API or a
  restored backup, never saved from a window) is capped by Squad's default for
  each missing tool, the same default the vault and team tools already use;
  the window shows the ladder's default, which can be wider for "Full
  access" members until the window saves them once.
- **A message's model and effort for the member's own engine still apply,**
  from the request's `harness` as from the composer: choosing among an
  engine's models is not a permission, and Model Security holds them where the
  person asked for it. The engine itself, its executable path and its access
  are the record's; `check-reliability` used to name a missing executable in
  the request only and now saves it first, as Settings does.
- **The record is the registered member over the bridge's own profile copy**
  (`profile.json`), which keeps fields an older registration lacks, such as
  the engine. Found by `check-control-plane`, whose member was registered
  without an engine and given one only by `/api/agents/provision`: with the
  registration alone it ran on Autohand Code instead of its Codex.
  Provisioning a saved member can no longer set its engine either; the check
  now saves the engine through channel-access first, as Squad does.
- **A member saved without any folder** (made through the API) is not scoped
  to one, as before; there is no per-folder permission to protect.
- A message in a sub-folder of a member's folder is refused like any other
  folder; the window only ever sends the folder itself.
- **The native grant key is still a file, and a process that leaves its
  parents still gets through.** Decision 6 is the caller trace, a bar and not
  a wall (ADR-0301): a double-forked process reads as the person and the key
  file still works for it. Moving the key off the file was looked at and
  depends on the owner credential's channel: the shell keeps the key across
  relaunches through that file because a bridge already running (started by
  the `squad` CLI or kept by the daemon) shares nothing else with a new shell.
  Holding it in the daemon's memory only moves it to whoever can ask the
  daemon, and the daemon's local API accepts the public context id or the
  control token in `ownership-control.json`, a file a member can read
  (`daemon/src/daemon.rs`, read, not tried); the environment is no
  better, because the bridge's starting environment, which carries the key on
  first start today, stays readable to the same user after the variable is
  deleted (`ps eww <pid>` showed a deleted variable, tried on this Mac). A
  key handed over only to a code-signed Squad app (ADR-0305), or one
  minted per launch with the shell restarting a stack it didn't start
  (ADR-0305's rejected option B), would close it.
- `POST /api/chat/question` (answering a member's `squad_ask`) and
  approving or declining a channel action are traced the same way since
  their own change: `check-person-decisions` asked both from a process the
  member's engine started and got 410 and 404 (the ids waited for nobody, so
  the lookup ran) on the code before, and 403 before any lookup after. Those
  cases don't hold a real waiting question or proposal; with the owner key
  (ADR-0305) both routes need the owner anyway.
- None of this stops a member with an unconstrained shell: it can still read
  the context id and save its own settings through routes outside the two
  ADR-0301 and decision 6 trace, or edit Squad's files.
  That is ADR-0305.

## Threat model: who reaches the local API

Written before choosing a credential (ADR-0305), from the code on this base
(read, not each one tried, except where a check is named).

**How it is reached.** The broker listens on 127.0.0.1. A loopback request
needs the ownership context id, which `GET /api/ownership/context` hands to
any caller. Origin is checked only when present; Host is not checked.
Anything off loopback needs a served bearer token and reaches only
`REMOTE_SERVED_PATHS`.

**Who holds the context id, and so the whole API:** the Tauri window and
Quick Chat (webviews at the bridge origin); the Rust shell (tray,
notifications, Quick Chat preferences, Computer Use consent); any browser tab
at the bridge origin; the `squad` CLI, daemon and analytics; the
control-plane MCP server, which any MCP client, or a member, can start;
engine hook forwarders; the phone host (inside the worker, calling as Squad);
member engines and everything they start; and other macOS users on the same
Mac, since loopback carries no user.

**Already scoped:** member tools (team, vault, connectors, Computer Use)
carry per-member tokens the worker checks; served remote tokens are stored
hashed, so a member can't forge one. A served token reaches chat, stream,
runs, runtime, presence, attachment upload and `GET`/`PUT` channel-access,
which saves as the person: a token holder can change permissions and turn
Model Security off. That is owner power by design.

**What changes things, open to any context-id holder before ADR-0305:**
member settings and permissions (channel-access `PUT`, the control-plane
abilities and folder routes, `PUT members/:id/runtime`); connectors, vault
items, provider and system settings; minting served tokens; remote access
(Telegram) and phone pairing; approvals (`/api/chat/permission`, questions,
channel actions, phone approvals); the Computer Use grant (behind a key in a
0600 file a member can read; ADR-0303 decision 6 traces the caller);
ownership (select, restore, reset, imports, cloud), logout and engine
sign-in; members (create, remove, import, provision); files and commands
(`/api/shell` runs any command, `/api/terminal`, folders, git, reveal,
installing an update); and every turn route.

**What same-user code on macOS can always do, so nothing here promises
more:** read and write every file the person can outside TCC-protected
folders (members inherit Squad's own TCC grants), including Squad's state
(`channels.json` holds permissions), its key files and, when the app was
installed by dragging, the app bundle's runtime; kill and restart Squad's
processes; read other same-user processes' arguments and starting
environment (`ps eww` showed a variable after the process deleted it, tried
on this Mac); run the engines' own CLIs with the person's logins; and, once
Accessibility is granted, drive Squad's window. A signed build's hardened
runtime stops debugger attach and code injection into the shell; a dev
build has no such protection.

So a credential can protect against: members whose file tools are limited to
their folders, or sandboxed, but whose shell reaches loopback; other macOS
users on the same Mac; and accidental or prompt-injected calls. **A member
with an unconstrained shell is the person,** and no credential changes that.

What was learnt on the way: the first run of `check-model-security.mjs` on
this base failed 18 of 38, which looked like the model-security lane broken by
the hermetic merge. It was the check: it used its own checkout as the
member's folder, and a hermetic bridge takes no folder outside its own HOME
(ADR-0302). With the folder moved inside, 38 of 38 pass. The same cause fails
several other checks on this base (`check-workspace-aliases`,
`check-routines`, `check-member-threads` and others, before and after this
change alike). The folder was moved inside in three checks that send turns:
`check-model-routing-bridge` then passes before and after;
`check-agent-channel-actions` (a TypeError reading `channelActions`) and
`check-run-channel-actions` (the Codex fixture reads as not signed in under
the hermetic HOME) still fail the same way before and after, for reasons
outside this change, and are not evidence either way.
Separately, ADR-0302's preload refused Vite's esbuild, which its own sandbox
allows, so no `--dev` check bridge could start; `scripts/lib/hermetic.mjs` now
allows that binary too.

`node scripts/check-person-decisions.mjs` (4 cases, decision 6; the
member's attempts come from a real process its fixture engine started) fails
2 of 4 before and passes 4 of 4 after. One later `check-model-security` run
on this lane timed out a save after 10 s with the Mac's load average at 214
(other lanes' checks); the two runs after it passed 38 of 38.

Evidence: `node scripts/check-turn-authority.mjs` (14 cases: one unit case of
the rule, 13 through real routes on a hermetic bridge with fixture engines;
on the code before this change 11 failed, listed above, and all 14 pass
after). `check-model-security` (38), `check-queues`, `check-team`,
`check-goal-bridge`, `check-remote`, `check-model-routing-bridge`,
`check-vault`, `check-chats` and `check-reliability` pass on this lane;
`check-vault`, `check-chats` and `check-reliability` failed on the first
version of this change (the request's model and effort were dropped, and a
member saved by an earlier turn without folders was refused), which is why
decision 1 keeps them and folderless members are not scoped. Both
ran under ADR-0302's guard: kernel sandbox, env from scratch, no real engine
or network, probed by `node scripts/check-hermetic.mjs` first.
