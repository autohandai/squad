# Autohand Squad Setup Guide

This guide is for contributors working on the local-first Autohand Squad web
app and standalone runtime. Read [CONTRIBUTING.md](CONTRIBUTING.md) before
submitting a change.

## Repository Shape

The repo has three main surfaces:

- `src/`: React UI for the Squad console.
- `server.mjs`: local Node bridge that serves the UI and talks to the
  installed `autohand` CLI.
- `daemon/`: Rust runtime that launches and controls the web app, daemon API,
  analytics daemon, and desktop tray/menu controller.

Release and installer logic lives in `.github/`, `scripts/`, and
`docs/release.md`. Product roadmap specs live in `goals/`.

## Prerequisites

Install these before working in the repo:

- Node.js 22.13 LTS or 24+ and Bun 1.3.13 for the web app, scripts, and local
  bridge.
- Rust 1.90 or newer with Cargo and `rustfmt` for the standalone runtime.
- The Autohand CLI on your `PATH` when testing real chat, run, terminal, or
  squad-member execution flows.
- A GitHub account and a fork of `autohandai/squad` when contributing through a
  pull request.
- Optional: a local `autohandai/community-skills` checkout if you need to test
  skill installation before remote registry fetches.

On macOS, the desktop tray binary appears as a menu bar controller. Windows and
Linux runtime builds are covered by CI, but local tray behavior depends on the
host desktop environment.

On Debian or Ubuntu, install the native tray build dependencies with:

```bash
sudo apt-get update
sudo apt-get install -y \
  libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev pkg-config
```

## First-Time Setup

From the repository root:

```bash
bun install --frozen-lockfile
bun run build
cd daemon
cargo build --bins -j1
```

Run the complete local stack:

```bash
./target/debug/squad
```

Open:

```text
http://127.0.0.1:19821/
```

The `squad` launcher starts the web application, local daemon API, analytics
daemon, and tray/menu controller. The visible web app stays on port `19821` by
default. If the daemon API would collide with the web app, the launcher moves
the daemon API to another local port.

New installations are routed to `/welcome` for account sign-in and mandatory
selection of one or more Git repositories. Setup creates one Chief of Staff
using Autohand Code and one `#general` channel, then opens that channel. Project
metadata informs specialist suggestions, which create nothing until you choose
Review and Save member. Existing completed/skipped setups remain valid. Runtime
recovery, account login and provider settings keep their existing controls.

Use these lifecycle commands from `daemon/`:

```bash
./target/debug/squad status
./target/debug/squad restart
./target/debug/squad stop
```

## Development Modes

Use web-only development when you are changing React UI, copy, local bridge
routes, or browser behavior:

```bash
bun run dev
```

This starts `server.mjs` in Vite middleware mode at
`http://127.0.0.1:19821`. It is the fastest loop for UI work and bridge API
changes.

Use the full runtime when you are changing launcher, daemon, analytics, tray,
state, release, install, or cross-process behavior:

```bash
bun run build
cd daemon
cargo build --bins -j1
./target/debug/squad
```

Use the production-style preview path when you need to verify the built web
bundle without the Rust launcher:

```bash
bun run build
bun run preview
```

## Local Configuration

The local bridge reads these environment variables when `server.mjs` starts:

| Variable | Purpose |
| --- | --- |
| `AUTOHAND_SQUAD_HANDOFF_RETRY_MODE` | Default failed-handoff retry behavior. Supported values are `checkpoint`, `manual`, and `disabled`. |
| `AUTOHAND_SQUAD_MAX_PROJECTS_PER_MEMBER` | Maximum associated projects or repositories per squad member. Values are clamped from `1` to `5`. |
| `AUTOHAND_SKILLS_REPO_DIR` | Optional local skills registry checkout used before remote skill fetches. |
| `AUTOHAND_HOME` | Optional global Autohand home. The bridge derives Squad runtime state from it unless `AUTOHAND_SQUAD_HOME` is set. |
| `AUTOHAND_SQUAD_HOME` | Optional isolated Squad runtime state directory. Useful for clean local tests. |

The Rust runtime also accepts Squad config through CLI flags, environment
variables, admin config, and user config. See `daemon/README.md` for the full
precedence order and supported runtime fields.

Example isolated run:

```bash
AUTOHAND_SQUAD_HOME=/tmp/autohand-squad-dev \
AUTOHAND_SQUAD_MAX_PROJECTS_PER_MEMBER=3 \
AUTOHAND_SQUAD_HANDOFF_RETRY_MODE=manual \
./daemon/target/debug/squad
```

## Local State

The app intentionally keeps most state local:

- Browser local storage (the desktop app's WebKit storage, or the browser for
  a dev server) stores roster, messages, theme, language, automations, tasks,
  and handoff preferences.
- `~/.autohand/squad/` stores everything the bridge owns: members under
  `web-state/agents/<member-id>/` (profile files and the member's isolated
  Autohand `config.json`), `channels.json`, `team.json`, chats, run history,
  the search index, queue records, logs, telemetry, sync and update state.
- `~/.autohand/squad-vault.key` (or the Keychain item `ai.autohand.squad.vault`
  on macOS) holds the vault key.
- `~/.autohandsquad/` (legacy: `~/.autohand-squad/`, `~/.qoderwake/`) stores
  member working folders.
- The packaged macOS app also keeps `ai.autohand.squad` folders under
  `~/Library` (WebKit, Caches, HTTPStorages, Application Support, Saved
  Application State, Preferences) and macOS privacy grants
  (`tccutil reset All ai.autohand.squad`).

For a clean UI-only test, clear the browser's local storage for
`127.0.0.1:19821`. For a clean squad-member profile, remove only the matching
`~/.autohand/squad/web-state/agents/<member-id>/` directory. To reset Squad to
a clean install, use Settings › System › Reset Squad: it moves the state
folder, the members' homes and working folders aside with a date and returns
to first run, keeping your sign-in. For a complete clean-out by hand, quit
the app (window and menu bar), back up and remove the items above, and leave
the rest of `~/.autohand` alone: `config.json`,
sessions and skills there belong to Autohand Code and hold your sign-in. A
new member copies that `config.json` for its account and provider settings
only; it never inherits its `permissions` block (ADR-0161).

For a clean first-run onboarding test, run `bun run check:fresh-install`.
Clearing `autohandSquad.v1.onboarding` or browser storage alone tests recovery:
the bridge keeps the team and setup receipt and restores them into a new window.
The check isolates browser and runtime data and never clears the operator's
squad. Repository choices survive refresh; failed validation or preparation
stays inline with a retry. Setup completes only after provisioning and the
default channel save succeed, and retries reuse the same member ID.
The New member form keeps its unfinished role/personality draft for that folder
after refresh and waits for preparation. Recommended roles have separate drafts.
Cancel clears that draft. A failed runtime-config check explains what to restore
before retrying and preserves the last confirmed personality.

The repeatable browser check is:

```bash
bun run check:onboarding:browser
bun run check:onboarding:recovery
bun run check:member-creation:browser
bun run check:member-config
```

These checks start isolated bridges and clean headless Chrome profiles. The
first verifies account gating, root routing, required repositories, Settings
resume, provider controls, existing preferences, real provisioning and explicit
specialist creation. The second covers interrupted preparation, partial saves,
concurrent retries, deletion and corruption. Neither executes a live provider
or login flow.
Screenshots are written to `.codex-artifacts/`.
The additional creation check covers the normal/custom role form,
recommended-role creation and a lost response after real preparation. Config checks
exercise real disk failures without executing a provider.

## LLM Provider

Autohand AI is the default provider and uses the account from `autohand login`;
`bun run dev` then reports it as configured with no further setup. Settings →
Providers lists the catalog models (Auto, Fantail, Moa) and accepts an optional
Autohand AI API key or a private gateway base URL. Settings files written before
this default (version 1) are moved to Autohand AI once when the account is
signed in; an unauthenticated workspace keeps its previous default.

## Autohand Code Version

`package.json` pins the Autohand Code CLI release (`autohand.cliVersion`).
`bun run cli:fetch` downloads and checksum-verifies that release into
`vendor/autohand-cli/` (git-ignored); `bun run check:sdk` proves the Agent SDK
drives it, and packaging refuses to ship anything else. Bump the pin, run the
fetch, and run `check:sdk` to upgrade. `AUTOHAND_SQUAD_CLI_DIR` points the
bridge, checks, and packagers at a different vendored directory.

## Logs

Structured logs use the OpenTelemetry Logs Data Model (OTLP/JSON lines). Run
`bun run check:otel` for the format checks and read `docs/observability.md`
for file locations, attributes, and the `OTEL_EXPORTER_OTLP_*` export settings.

## Desktop Shell

`bun run desktop:stage` copies `server.mjs`, `dist/`, `server/`, the Agent SDK,
and the vendored CLI into `src-tauri/runtime/`, and builds the sidecars
(`autohand-squad-daemon`, `autohand-squad-analytics`, `squad`, plus the
current Node) into `src-tauri/binaries/<name>-<triple>`. `bun run desktop:build`
then produces the installers under `src-tauri/target/release/bundle/`.
`bun run desktop:check` type-checks the shell without bundling. Stop the dev
bridge before launching the app: both use port 19821.

The desktop app is its own tray and window, so it does not ship or need the
legacy `autohand-squad-tray` binary: it sets `AUTOHAND_SQUAD_DESKTOP_SHELL`
to its executable, preflight then reports the desktop app as the controller,
and the runtime records the app's pid in `~/.autohand/squad/tray.json` so
`squad start` and `squad status` reuse it instead of launching a tray. To
replace a legacy install, remove `~/.autohand/squad/bin` (state files stay),
copy the `.app` into `/Applications`, and launch it.

## Bridge Only (no tray, no daemon)

`bun run dev` starts only the Node bridge on http://127.0.0.1:19821; it does
not start the launcher, the daemon, or analytics, and it does not need them.
If a tray icon or daemon is running, it comes from the installed desktop app
(usually launch-at-login), whose bundled web server also claims port 19821.
Stop it with the tray's **Quit** or:

```bash
./daemon/target/debug/squad stop      # or the installed `squad stop`
./daemon/target/debug/squad status    # everything should report running: false
```

The sidebar's **Restart to update** button appears only when a running daemon
reports an available update.

## Sign-in

Development uses your own `~/.autohand/config.json`; a signed-out config shows
the sign-in gate at `/`. To exercise the gate without signing out, run a
second bridge with `AUTOHAND_USER_CONFIG_PATH` pointing at an empty file.
Harness sign-in flows are `POST /api/harnesses/login {id}` and
`GET /api/harnesses/login?id=`; they run the vendor CLI login and never touch
credentials.

## Agent Harnesses

Members run on one of three engines, chosen per member in **Runs with** and
changeable later from the member's Harness page:

| Harness | Interface | Readiness check |
| --- | --- | --- |
| Autohand Code (default) | bundled `@autohandai/agent-sdk` CLI over JSON-RPC | bundled CLI present and `autohand login` completed |
| Codex | `codex exec --json` (resume by thread id) | `codex` on a GUI-safe PATH, `~/.codex/auth.json` or `OPENAI_API_KEY` |
| Claude Code | `claude -p --output-format stream-json --verbose` (resume by session id) | `claude` on a GUI-safe PATH and a completed first run |

Readiness is served by `GET /api/harnesses` (add `?refresh=1` to bypass the
five-minute cache) and tested with `POST /api/harnesses/test`. The bridge maps
the permission ladder to each vendor: restricted → Codex `read-only` / Claude
`plan`; interactive → `workspace-write` / `acceptEdits`; unrestricted →
`danger-full-access` / `bypassPermissions`.

To develop against a local SDK checkout instead of the published package:

```bash
AUTOHAND_AGENT_SDK_DIR=/path/to/tin-wrapper/typescript bun run dev
AUTOHAND_AGENT_SDK_DIR=/path/to/tin-wrapper/typescript bun run check:sdk
```

Run `bun run check:harness` for the deterministic adapter checks (no vendor
calls) and `./daemon/target/debug/squad doctor` for the launcher preflight.

## Verification

Use the smallest check that proves your change, then run broader checks before
opening a PR.

For docs-only changes:

```bash
git diff --check
```

For web UI, bridge API, copy, routes, or frontend state:

```bash
bun run check:server
bun run check:onboarding
bun run build
```

For runtime, daemon, analytics, tray, state, or launcher behavior:

```bash
cd daemon
cargo fmt -- --check
cargo test -j1 -- --test-threads=1
cargo build --bins -j1
```

For release workflow, installer manifest, or package scripts:

```bash
bun run check:release
```

For a full local preflight:

```bash
bun run ci
```

When changing user-visible UI, verify the exact route in a browser. Important
routes are listed in `README.md`. When changing release behavior, also review
`docs/release.md`.

## Troubleshooting

For missing history, a full window cache or a save warning, see
[storage and recovery](docs/storage-and-recovery.md). Check the selected
Squad and preserve any pending draft before clearing browser data.
To reproduce safely, `bun run check:storage-full:browser` and
`bun run check:channel-history:browser` use isolated local data.

If port `19821` is busy, stop the existing stack first:

```bash
cd daemon
./target/debug/squad stop
```

If the built app is stale, rebuild before relaunching:

```bash
bun run build
```

If the UI says the Autohand CLI is missing, confirm that `autohand` is on your
`PATH` and that `autohand --version` works in the same shell.

If skill installation does not find a local skill, set `AUTOHAND_SKILLS_REPO_DIR`
to a local skills repository or let the bridge fetch from
`https://skilled.autohand.ai`.

If runtime behavior looks wrong after repeated tests, start with
`./target/debug/squad status`, then stop the stack and use an isolated
`AUTOHAND_SQUAD_HOME` for the next run.

## Contribution Checklist

Before opening a PR:

- Follow [CONTRIBUTING.md](CONTRIBUTING.md) and the
  [Code of Conduct](CODE_OF_CONDUCT.md).
- Keep visible product language consistent: use `Autohand Squad` and
  `squad member`.
- Preserve legacy compatibility unless the PR explicitly removes it.
- Update README route, behavior, setup, or configuration sections when the
  user-facing contract changes.
- Update `SETUP_GUIDE.md` when local setup, state, validation, or contributor
  workflow changes.
- Update `docs/release.md` when release, installer, manifest, or CI gates
  change.
- Add or update focused tests when changing shared runtime, bridge, state, or
  release behavior.
- Fill out the pull request template with release impact and verification.
- Ask for owner review on changes under `daemon/`, `server.mjs`, `src/`,
  `.github/`, `scripts/`, and release docs.
