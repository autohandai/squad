# ADR-0302: Checks never reach a real engine, login or provider

Status: accepted, 2026-12-01. On lane/hermetic-checks, from b34fece on (esbuild and
GIT_OPTIONAL_LOCKS from lane/local-auth, promisify found by
lane-model-security, the folder rules by lane-remote-offline). b34fece's
message says ADR-0299 by mistake: that number belongs to another lane, and
the commit was already merged elsewhere when the clash was found, so the
message stays and this record is the correction.

## Context

On 30 November `check:member-by-chat:browser`, run repeatedly on a
developer Mac to chase a flaky failure, answered a turn with **real Codex**
(`gpt-6.2-astra`, "fallback via Codex") on the owner's account. The check
means to use a fake Claude engine. A page dump from one failing run proved
one live turn; up to ten were likely.

How a check could get there, read from the code:

- **The caller's environment went in whole.** About 30 checks spawned
  `server.mjs` with `{ ...process.env, … }`, and `startBridge` (about 100
  checks through `scripts/lib/reliability-browser.mjs`) did the same. HOME
  was the person's, so `~/.codex/auth.json`, Claude's keychain login and any
  `*_API_KEY` in the shell (the owner's has `KIMI_API_KEY`) were visible.
- **PATH alone could not isolate.** `server/harness/discovery.mjs` appends
  `/opt/homebrew/bin`, `/usr/local/bin` and the usual user folders whatever
  PATH says, so the real `claude`, `gemini` and `opencode` there were found
  even by a bridge given an empty PATH (shown by `check-hermetic.mjs`
  failing that way before the switch below).
- **The default engine resolved to a real CLI**: the vendored one
  (`vendor/autohand-cli`, present after `cli:fetch`) or the SDK's bundled
  one. With the fixture's fake token it failed, and model fallback moved the
  turn to the next ready engine: the real Codex.
- **Engines run without a turn.** The project observer is on by default and
  reviews members' projects (a member's workspace counts even with no
  projects) a short while after start; the workflow/routine scheduler, the
  always-on agenda and mail polling run on timers. `PATCH {enabled:false}`
  on the observer is silently ignored; `{settings:{observeAssignedProjects:false}}`
  is the form it reads.
- **member-by-chat's own flake**: its "point the member at the fake engine"
  step does not always hold (see the follow-up), and the turn then runs on
  the default engine. With real engines around, that meant a real call.

## Decision

Every check that starts a bridge or engine goes through
`scripts/lib/hermetic.mjs` (`spawnBridge`; `startBridge` uses it), which
applies four layers. They overlap on purpose; not every layer was shown to
stop the Codex call alone, and two had holes (below).

1. **An environment built from scratch.** HOME is the check's temp folder;
   CODEX_HOME, CLAUDE_CONFIG_DIR and the XDG folders are inside it; PATH is a
   folder of links to a few system tools (no engine, no npx/uvx) plus fakes
   the check keeps inside its folder; keys are dropped unless their value
   starts with `fixture`. With HOME empty, `security` finds no login keychain
   (`security list-keychains` lists only the System keychain), so Claude's
   keychain login is out of reach.
2. **Product switches, honoured only for a check** (`server/check-switches.mjs`):
   `AUTOHAND_SQUAD_ENGINE_PATH_ONLY` (discovery searches PATH only; no
   vendored or SDK-bundled CLI), `AUTOHAND_SQUAD_BACKGROUND_WORK=off[:kinds]`
   (observer, scheduler, agenda and mail don't start unless named), and
   `AUTOHAND_SQUAD_CHECK_WORKSPACE_ROOT` (a check's members may use folders of
   the repository it runs from, since only folders inside HOME are accepted
   otherwise). A stray value in a person's environment must not hide their
   engines or stop their routines, so all three are ignored unless
   `AUTOHAND_HERMETIC_DIR` holds a marker naming itself, HOME is that folder,
   Squad's state is inside it, and any identity origin is loopback. Both the
   broker and the worker log the active switches at boot.
3. **A preload** (`hermetic-preload.mjs`, through NODE_OPTIONS, so every node
   child inherits it) refuses to start any program outside the check's folder
   and the linked tools, and any connection off this machine, before it
   happens, and records engine attempts.
4. **The macOS kernel sandbox** (`sandbox-exec`) around the bridge and all it
   starts: no outbound network except loopback, and no program outside the
   check's folder, the linked tools, the system and Vite's esbuild.

And it checks before any turn:

- **Network probe**: curl inside the same sandbox (a program the preload
  can't reach) must reach a loopback server and must not reach 1.1.1.1 or
  example.com. Otherwise the check stops (exit 97).
- **Readiness**: once the bridge is up, an engine reported ready from outside
  the check's folder stops the check. The observer is set off with the form
  it reads and must read back off and not running, unless the check named it.
- **Any engine attempt** recorded by the preload (a fallback, a probe) stops
  the check with exit 97, so a fallback to a real engine is a hard failure,
  never a silent pass.

`check-hermetic.mjs` proves it with a decoy `codex` (on PATH, with a login
file and a key) that records being called. Without the guard the decoy is
found and called; with it, it is not found, is refused by full path, through
a shell and as a fallback, and is never run. Against a real bridge the
observer reads back off, no real engine is ready, the switch is logged, and
the decoy records zero calls. The switches are shown ignored for the
installed app's configuration and five other non-check setups. It also
fails if a script in `scripts/` spawns `server.mjs` itself (two named
exceptions, below). That is a text match, and it missed a daemon that starts
the bridge (below). Each layer was also broken on purpose, one at a
time, and the check failed every time at its own assertion or with exit 97
naming the cause.

## Consequences

- **Kernel layer on macOS only.** On Linux (CI) the environment, switches,
  preload and probes apply, but a shell given a real engine's full path is
  not blocked. CI runners have no engine logins.
- **Chrome is not inside the sandbox**: browser checks drive a headless
  Chrome from the check process. It talks to the bridge only.
- **Sign-in probes** have no switch of their own: with no engine, no login and
  no network there is nothing for them to reach.
- **Outside the guard on purpose**, six live checks: `check-collaboration-live`, `check-first-run-live`, `check-member-profiles-live`, `check-natural-workflows-live`, `check-onboarding-live`, `check-reliability-fixture`. The five `*-live` ones need
  `SQUAD_LIVE_CHECKS=1`, say they use the real account, and otherwise skip
  with exit 0; `startBridge` refuses a live-identity bridge without it.
  `check-reliability-fixture` is in CI through `check:release`: its
  preparation throws on purpose before any bridge starts. Also outside:
  `capture-product-shots` (a screenshot tool) and
  `verify-collaboration-handoff` (a manual verifier).
- **Changed behaviour for checks**: a check now has no ambient engine. Checks
  that leaned on one (member-by-chat could not even create its member) need
  their own fakes; `fakeAutohand()` gives a CLI that is installed and signed
  in but fails any turn.
- **Lost: onboarding on a packaged runtime.** `check-fresh-install`'s packaged
  mode runs the staged runtime's own CLI, a real engine, so it is live-only now
  and was not shown to work under the guard. `check-runtime-bootstrap` proves
  the vendored lookup with a fixture CLI only. Nothing in the guarded checks
  proves the staged runtime's onboarding or that it finds its bundled CLI
  (ADR-0148's amendment says the same).
- **Not done**: Dreams (lane/dreaming) are not covered by the background
  switch.
- **Two things are no longer tested.** `check-cloudflare-connectors` used to
  register with Cloudflare's live servers; a check has no internet, and the
  local-server OAuth check doesn't show that Cloudflare still accepts it.
  `check-face-follow-browser` used to test drawn birds' opening beaks; every
  bird is painted now (ADR-0271), and the check fails if one is drawn again.
- **The folder watcher runs with background work off.** When a page publishes
  assigned projects, the observer starts `project-observer-watcher.mjs`, seen in
  `check-member-controls-browser`. It only marks a folder due for a scan, and
  scans are off (the loop never starts, the scan route refuses), so it reaches
  nothing. Not switched off, so as not to change server code at the end.
- **Three browser checks on 2 December, after the 67-run:** dictation ran its
  stand-in voice helper from outside the check's folder, so the guard refused
  it; it now writes it inside and exits 0. memory needs the daemon's debug
  build: here a copy of the 30 November build (no daemon change since)
  exits 0; CI builds its own. read-aloud needs the reading voice model, which
  CI fetches (`voice:fetch`) and this Mac doesn't have; it rests on GitHub.

### Known gap: browser checks no workflow runs

Found on 2 December by expanding package scripts from every workflow file.
That is static reading, and Playwright configs weren't included. Such a check
can go stale unseen: `agent-channel-actions --browser` had. Adding them to
ci.yml is a later change for the owner to approve.

- `--browser` modes of checks CI runs plain: agent-channel-actions,
  runtime-bootstrap, claude-model-recovery, owned-data. release.yml sets
  `AUTOHAND_REQUIRE_BROWSER=1` for agent-channel-actions, which ignores it.
- In neither mode: channel-goals, member-threads, natural-automations,
  queue-admission.
- Whole checks: account-settings, appearance-skins, automations, bird-picker,
  channel-history, chat-timing, collaboration-cycle, computers, connectors (no
  package script either), face-follow, first-run-cards, fresh-install,
  legacy-auto-import, loading-states, marketplace, marketplace-in-app,
  member-creation, member-workspace, one-startup-surface, owner-switcher,
  quick-chat-theme, storage-full, team-builder, team-channels.
- `verify-`: channel, collaboration-handoff, goals, onboarding-browser,
  work-profile.

## What was wrong on the way

- **"Closed" that wasn't.** The Agent SDK starts the CLI it bundles when given
  none. The first fix exempted any `AUTOHAND_AGENT_SDK_ENTRY`, and a decoy
  test then failed on it (exit 97, the repository's bundled CLI). The rule
  now is: an SDK without a CLI must be the check's own and bundle none. A
  copy of the real SDK with a recording decoy as its CLI, in a folder the
  other layers allow, is never executed.
- **The guard broke the product it was guarding.** The preload's `execFile`
  lost Node's `promisify.custom`, so `promisify(execFile)` resolved to a bare
  string and product code read no output. Some check failures were this.
- **`exec` and `execSync` were not covered.** With the kernel sandbox off, as
  on Linux, the decoy ran through `exec`. Shell commands are now read word by
  word; a name built from shell variables still gets past the preload.
- **`realpathSync('')` is the current folder**, so an empty switch counted as
  the checkout until a test caught it.
- **Conversions were called clean on `node --check` alone**; two had their
  import inside a fake engine's source and failed at run time.
- The network probe first used a provider's host. With the sandbox off on
  purpose, curl reached it once (one GET, no key). It uses example.com now.

- **A bridge started by the daemon was missed.** `startSupervisedBridge` gave
  the daemon the caller's whole environment, and the daemon starts the
  bridge; the rule above looks only for `server.mjs`. `squad stop` in
  `check-stop-isolation` had that environment too, though it starts nothing.
  Other scripts still pass the caller's environment to children that are not
  bridges; they had not all been read when this was written.

- **"Observer off" was read once.** A page that opens the app saves the
  observer setting as on again (found by lane-remote-offline on a bridge
  orphaned for 23 hours, whose observer stayed unstarted). Worse, `POST
  /api/project-observer/scan` ran a review cycle without the observer having
  been started: the new test got 202 with background work off. The route now
  refuses. Evidence from before this says the observer was off at the start,
  not that no scan was asked for.
- **A guard stop left browsers behind.** It exits the process, which skips
  the check's `finally`; two headless Chromes ran on for 45 and 62 minutes.
  It now stops everything the check started. A check killed from outside (a
  `timeout`) can still leave one.

## Not covered yet (second landing)

Checks that load engine code in their own process have no bridge to guard.
Nineteen of them now run whole through `scripts/hermetic-run.mjs`, from their
package scripts, and all pass there with the decoy engines on PATH never
called. **Do not run them with plain `node` on a machine with engine logins**:
none has been read, so none is cleared. They are
artifacts, attachment-inputs, chat-history-admission, claude-sdk,
conversation-goal-race, goal-lifecycle, harness-adapters, harness-timeouts,
harness-usage, legacy-auto-import, member-draft, model-routing,
observer-watch, owned-lifecycle, owned-transactions, project-observer,
sdk-sessions, sign-in-opener, squad-ownership.
The list comes from text and imports, so it may not be complete.
`scripts/ci-coverage-baseline.json` names every
script CI runs outside the guard as unread; `check-ci-coverage` fails
only on a new one. It reads text and relative imports, so a computed import or
a program started by another program gets past it.

The baseline has 48 entries today: 36 start programs outside the guard,
20 give a program the caller's environment, and 2 load engine code in their own
process (an entry can have more than one).

**Do not run `check-owned-remote` or `check-owned-backups-browser` locally** on a
machine with engine logins: both start a real ownership broker in their own
process. The first connects to the machine's own network address and the
second drives Chrome, so neither runs inside `hermetic-run`. Four more like
them now do (owned-data, owned-engines, team-local-preferences,
automatic-updates). They had counted as guarded, because the coverage check
took importing a utility from the helper's file for using the helper, and they
were run locally once on 1 December outside the guard. Read in part: no chat,
run, queue or goal route is called, and each ran 1 to 2 s, short of the
observer's 30 s. That is not proof.

**What rests on GitHub alone.** Not run on the Mac this was written on: steps
for Windows (owned-windows, the Windows supervision step), the Linux build
steps, and steps that build Rust or package a release (daemon and desktop
builds, release packaging and its dry run). `check-hermetic` has not run on
Linux or Windows: there its kernel-sandbox cases don't apply, and its decoys
are shell scripts. On Windows the guard is only the scratch environment and
the switches, for one packaging check, and that is untested. The daemon and CLI checks here used the debug build from
the dreaming lane (30 November, 13:17 to 13:34; no difference in `daemon/`
from this branch, and no commit there since).

**The engine switch is not enough by itself.** It needed five corrections
after it was first called closed: the SDK's bundled CLI, a fake-SDK exemption
that was too wide, the vendored and managed places, folders the daemon adds to
PATH, and a CLI named outright. Trust it with the preload and the kernel
sandbox under it, not alone.

**Bisecting:** skip `ed06623`. `check:hermetic` is red there because the new
coverage check found its own two scripts unlisted; `e7f769d` fixes it. The
commits were already another lane's base, so they were not rewritten.

## Checks that may have called a real engine before this

Read from main's scripts at ef8291a by pattern, so B and C are not proof,
and a check missing from them is not cleared. A failed first engine moved to
any engine that reported ready (automatic fallbacks). CI has no engine
logins; the risk was local runs on machines that do. Checks on other
branches were not read. The project observer could also review with a real
engine, with no turn sent, in any check whose bridge lived past 30 s.

- **Confirmed**: `check-member-by-chat-browser` (one real Codex reply
  seen; up to ten likely on 30 November and 1 December).
- **Attempt observed under the guard** (the bundled Autohand CLI, refused):
  `check-appearance-skins-browser`, `check-connectors`, `check-dictation-browser`.
- **Likely** (send turns or provision members, no Autohand stand-in of their
  own): `artifacts.spec`, `check-account-settings-browser`, `check-acp`, `check-always-on`, `check-bird-picker-browser`, `check-channel-history-browser`, `check-chat-progress-browser`, `check-chat-timing-browser`, `check-chats-browser`, `check-chats`, `check-claude-model-recovery`, `check-computer-use-bridge`, `check-control-plane`, `check-conversation-history-browser`, `check-engine-model-browser`, `check-execution-panel-browser`, `check-first-run-cards-browser`, `check-hooks`, `check-inbox-browser`, `check-loading-states-browser`, `check-member-by-chat`, `check-member-config`, `check-member-default-routing-browser`, `check-member-workspace`, `check-memory-browser`, `check-mobile-cards`, `check-model-fallbacks-browser`, `check-model-routing-bridge`, `check-queues`, `check-reliability`, `check-render`, `check-settings-browser`, `check-stop-isolation`, `check-team-builder-browser`, `check-team-builder`, `check-team`, `check-vault`, `check-work-plans`, `verify-channel-browser`, `verify-collaboration-handoff`.
- **Possible** (some fakes): `check-agent-channel-actions`, `check-automations-browser`, `check-chat-attachments-browser`, `check-chat-warmth`, `check-collaboration-cycle`, `check-engine-output`, `check-goal-bridge`, `check-member-creation`, `check-member-profiles`, `check-member-threads`, `check-natural-automations`, `check-outside-context`, `check-permissions`, `check-project-observer-bridge`, `check-queue-admission`, `check-responders`, `check-routine-webhooks`, `check-routines`, `check-run-channel-actions`, `check-system-reset`, `check-team-proposals-browser`, `check-thread-warmth`, `check-workspace-aliases`, and
  `check-chat-attachment-delivery` (first misread as live).

## Not finished when this was written

Under the guard 85 of 121 checks had passed at least once, on earlier
commits; all need a rerun on the final one. A full `bun run ci` had not run
under the guard. This section is replaced by the results before landing.

## Let the shared fixture create the isolation boundary

The Dreaming fixtures set a partial home and the marker for an already
prepared check. That skipped setup of the fixture command path. The
engine guard stopped an attempted launch of the installed Claude command.
Use the regular hermetic environment for both Dreaming checks and pass only
their specific overrides. Setup now depends on the shared launcher.
`scripts/check-dreaming.mjs` and the Dreaming browser checks pass with
the guard enabled.

## Exercise compressed CLI archives on Linux

Linux job 151042715811 reached checksum refusal and then timed out waiting
for a verified CLI. The runtime opens a compressed tar archive. The isolated
tool directory provided tar but omitted gzip, which GNU tar invokes for
this archive. Include gzip among the linked system tools and report the
last setup error when waiting for readiness. This adds one executable
to fixture environments. The downloader and its checksum requirement stay
unchanged. Local Mac runs use a different tar implementation.
