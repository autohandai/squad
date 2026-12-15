# ADR-0305: An owner key for Squad's own window

Status: accepted, 2026-12-01, by the owner, on the options in ADR-0303's
threat model. Being built in steps (a) to (e) below; each step amends this
record with what it proved when it lands.

## Context

ADR-0303 wrote down who reaches Squad's local API: anything that can read the
public ownership context id, which is every process on the Mac, including a
member's shell and other macOS users. Turns no longer believe a request's
description of a member (ADR-0303), and two person-only decisions trace their
caller (ADR-0303 decision 6, ADR-0301's `caller-process.mjs`), but every
other write is open: a member's process can change its own or another
member's settings through routes nobody traces, mint a served token, approve
a channel action, run `/api/shell`, and so on.

The hard part is not the key, it is handing it over. The window is a web page
at `http://127.0.0.1:19821`, which any program can also load. When Squad's
app opens, its stack is often already running (started by `squad start`, or
kept alive by the daemon), so the new window shares nothing with it that a
member couldn't read too: files are readable, a process's starting
environment is readable (`ps eww`), and the daemon's local API takes the
public context id or a control token from a readable file. Something has to
tell Squad's own app apart from any other program. On macOS the one thing a
member can't fake is the app's code signature.

## Decision

1. **An owner key, per daemon launch, in memory only.** The Rust daemon mints
   two 32-byte secrets when it starts: the owner key, for Squad's windows, and
   the native key, for the Computer Use consent only Squad's native code may
   send. Neither is written to a file, an environment variable, a log, a URL
   or the context endpoint.
2. **The daemon starts the bridge and hands both keys over its stdin.** Every
   bridge start, the first one included, goes through the daemon, which
   writes one JSON line to the new process's stdin and closes it; the bridge
   reads it before anything else. The bridge's worker never receives them:
   it gets its own internal capability over IPC (decision 6).
3. **Only Squad's signed app can fetch the keys.** The daemon listens on a
   Unix socket in Squad's state folder. For each connection it reads the
   peer's audit token and asks macOS whether that process's code satisfies
   a requirement: signed by the same Team ID as the daemon itself, with the
   identifier of Squad's app (first also its `squad` sidecar: see "A
   signature is not a person"). Only then does it answer.
   A member can connect but can't pass the check; the hardened runtime keeps
   it out of the signed app's memory.
4. **The window gets the owner key from the app, in memory.** A Tauri
   command, allowed only to the main and Quick Chat windows at the bridge's
   origin, returns the owner key; the page keeps it in a variable and sends it
   as `x-squad-owner` on every write. The native key stays in Rust and moves
   the Computer Use consent off the `native-grant-token` file.
5. **Writes need the owner.** Every request that changes something needs the
   owner key, a paired browser's cookie (decision 8), the internal capability,
   or, in a dev bridge only, the dev switch (decision 9), except:
   - routes whose callers already carry their own token (member tools,
     connector launchers, routine webhooks, the OAuth callback) and the
     read-only `POST`s;
   - engine hook forwarders (`/api/hooks/*`), which only record runs;
   - an MCP token's routes (decision 6) and a served token's routes.
   Reads keep working with the context id: everything they show is in files
   the same user can read anyway.
6. **Scoped tokens for the other callers.** The phone host, account profile
   sync and the bridge's own management calls run inside the worker and use
   an internal capability the broker gives the worker over IPC at startup.
   MCP clients (Claude Desktop, Cursor, Autohand Code) use an MCP token the
   person creates in Settings, stored hashed, sent by `squad mcp`; it reaches
   the routes the control plane uses and nothing that approves, signs in,
   pairs, mints tokens or changes ownership. Served remote tokens keep their
   routes; minting one now needs the owner.
7. **Host and Origin.** A request without a served bearer must name a
   loopback host and the bridge's port in `Host`, and an `Origin`, when
   present, must be the bridge itself. This stops a web page that rebinds its
   own name to 127.0.0.1.
8. **A plain browser pairs.** Opening Squad in a browser shows everything and
   changes nothing until paired: the page asks for a one-time code, which the
   person approves in the app (only there: see "A signature is not a person"). The browser then
   holds an HttpOnly, SameSite=Strict cookie for this bridge launch.
9. **The dev switch.** `bun run dev` keeps today's behaviour, trusting the
   context id, through an explicit switch the bridge honours only with
   `--dev`, only when no key arrived on stdin, and never when it runs from an
   app bundle.
10. **Old clients are told what to do.** A window from before this change
    gets "Reload Squad" on a write; an MCP client without a token gets
    "Reconnect this MCP client in Squad Settings › MCP". If the app can't
    get the key (an unsigned build, a daemon from another install, a socket
    refused), the window says why and offers the way forward, restarting
    Squad's service or reinstalling the signed app. The owner is never left
    with a window that silently can't save.
11. **`caller-process.mjs` stays** as a second layer on the routes it covers,
    until MCP and served tokens exist everywhere; then it is removed.

## Alternatives considered

- **B, the app starts the stack and passes a key over a pipe,** restarting a
  stack it didn't start. Works on every platform with no signature check,
  but opening the app after `squad start`, or after the window was closed,
  restarts the bridge and stops every running turn. Rejected for that cost;
  it stays the fallback idea for Windows and Linux, which this decision
  doesn't cover.
- **C, a Keychain item limited to Squad's app.** A member reading it through
  `security` gets a macOS prompt the person can click through, Node can't
  read it without being on the item's list, and every unsigned dev rebuild
  prompts. Weakest of the three; rejected.
- **OPEN, keep the context id as the credential.** Every program, every
  member's shell and every other macOS user keeps the owner's whole API.
  Rejected: it is the problem.
- **GRACE, accept MCP clients without a token for a while.** A grace period
  is exactly the window a member needs, since `squad mcp` is a command any
  process can start. Rejected for "Reconnect in Settings".
- **REMOVE, drop `caller-process.mjs` now.** The key gates the window's
  writes, but MCP routes reachable with a token a member might read from an
  MCP client's config still benefit from tracing the caller. Rejected until
  MCP and served tokens are everywhere.

## Consequences

- **A member with an unconstrained shell is still the person.** It can edit
  Squad's state files, including `channels.json`, kill Squad, read an MCP
  client's config for its token, run the engines' CLIs with the person's
  logins, and with Accessibility drive the window. The key stops the cheap
  path (`curl` with the context id), members whose file tools are limited to
  their folders, other macOS users, and accidental or injected calls.
- **macOS only.** Windows and Linux have no code-signature check here; the
  bridge there runs as before until a separate decision.
- **Unsigned builds can't get the key.** Dev builds use the dev switch; an
  unsigned build that isn't `--dev` can't save from its window and says so.
- **An MCP token lives in the MCP client's config**, which a member can read.
  It reaches less than the owner key, and `caller-process.mjs` still traces
  the abilities and folder routes.
- **A daemon restart mints new keys,** so a running bridge holding the old
  ones must restart with it, and a paired browser pairs again.
- **Setup changes for MCP clients:** each needs a token from Settings once.

## Evidence, step by step

**(a) Host and Origin.** `node scripts/check-local-gate.mjs` (Host and
Origin cases, raw HTTP to a hermetic bridge): before, a request naming
`attacker.example` in Host got the API's answer (200); after, 403
`host_denied`, for the API and the app page alike, while `127.0.0.1`,
`localhost` and `[::1]` on the bridge's port, the bridge's own Origin, and a
served-token request from another computer's name are unaffected. Origin was
already enforced; its case passed before and after.

**(b) Scoped tokens, recognised but not yet required.** The broker now tells
callers apart and passes the result to the worker in `x-squad-caller-kind`,
which it always sets itself: `internal` (the worker's own calls, with a
capability the broker hands it over IPC at start and never puts in an
environment), `mcp` (a token minted at `POST /api/ownership/tokens`, shown
once and stored as a SHA-256 hash in `ownership-tokens.json`), `remote` (a
served bearer) and `local`. `squad mcp` sends `AUTOHAND_SQUAD_MCP_TOKEN` from
its client's config. `GET /api/system/caller` says how a request was taken
and whether the bridge's own calls reach the broker as itself, for the
window to explain a refusal in step (e). Nothing is refused for its kind yet;
step (c) does that. `check-local-gate` (b) cases: 4 of 4 failed on bc37a7a
(no kinds, no token routes, no header from `squad mcp`) and pass after; a
forged `x-squad-internal` or `x-squad-caller-kind` from a caller is replaced.
The phone host (`check-mobile-host`, `check-mobile`, `check-mobile-runtime`),
`check-control-plane`, `check-turn-authority`, `check-person-decisions` and
`check-model-security` pass with the worker's calls carrying the capability.
Not proven here: that no engine's environment holds the capability, beyond
reading the code (it travels only in the IPC start message).

**(c) The owner key and the gate.** Built as decided, with these specifics:

- `daemon/src/owner_keys.rs` mints the keys, serves `owner.sock` (0600) and
  checks each peer through its audit token (`LOCAL_PEERTOKEN`) with
  `SecCodeCopyGuestWithAttributes` and `SecCodeCheckValidity`. The
  requirement is the daemon's own Team ID with identifier
  `ai.autohand.squad` or `squad`. **An ad-hoc signed bundle** (the local
  builds the owner makes) has no Team ID, so it holds peers to the code
  hashes of the app and sidecar beside it; weaker, since ad-hoc code has no
  hardened runtime and a copy run with an injected library passes, but it
  keeps a local build usable without the dev switch. Anything else (a
  `cargo run` daemon, `tauri dev`) mints no keys and starts the bridge
  without them, so the dev switch applies.
- **The daemon starts the bridge.** `squad serve` and the app's bootstrap
  ask the daemon over the socket (`start-bridge`, waiting up to 3 s for a
  daemon that has just started); the daemon runs its own runtime, never a
  path from the request. Its supervisor hands the keys to a restarted bridge
  only when the recorded server path is its own runtime: that record is a
  file a member can write, and would otherwise name the script that receives
  the keys. Without a daemon that can, the bridge starts as before, without
  keys.
- **The gate is in the broker** (`server/ownership/owner-gate.mjs`): every
  write needs the owner key, the internal capability, a route's own token, or
  the MCP token outside the refused routes; reads keep the context id. The
  dev switch is `AUTOHAND_SQUAD_DEV_OWNER=context`, set by `bun run dev`,
  `desktop:dev` and the checks' owned-bridge fixture, ignored with keys and
  inside an app bundle. It is not tied to `--dev` as first written, because
  most checks start a non-dev bridge.
- **The native key replaces the key file** whenever keys exist: the broker
  checks it and tells the worker only that it matched.
- The window installs a `fetch` wrapper (`src/lib/owner-key.js`) that adds
  the key to same-origin writes and, on `owner_required`, asks the app once
  more, for a daemon that restarted with new keys.

Evidence: `node scripts/check-owner-gate.mjs` (12 cases; the bridge is
started the daemon's way, keys on stdin): on dccda03's broker, 6 of the 11
then written failed (a program with the context id saved a member as
unrestricted, minted tokens and ran `/api/shell`; the file key granted
Computer Use; a member's own process was stopped only by the caller trace,
403); all 12 pass after, including a member's engine-started process
refused with 401, an MCP token allowed to start a run but refused on
permissions, approvals, tokens and `/api/shell`, and hook forwarders and the
phone host's internal calls unaffected. `cargo test` in `daemon`
(`owner_keys`, the stdin hand-over, the supervisor and reaping tests) and in
`src-tauri` (`owner_key`, `computer_use`) pass. The signature test runs real
macOS code signatures and audit tokens: copies of the test binary ad-hoc
signed with identifier `ai.autohand.squad.check` get the keys; signed
`ai.autohand.squad.other`, and the linker-signed test binary itself, are
refused.

**Not proven on a real signed build:** the Team ID requirement (no Developer
ID certificate was used), the code-hash requirement of an ad-hoc bundle (no
bundle was built), the `squad` sidecar's real identifier (assumed `squad`),
the hardened runtime keeping a member out of the app's memory, and the app
end to end: daemon, socket, shell, webview and bridge together. The shell's
changes were compiled and unit-tested, not run. `src-tauri` tests were built
against placeholder sidecars (`src-tauri/binaries`, ignored by git).
Windows and Linux are unchanged (`legacy`).

**(d) Pairing and (e) the window's words.** A browser starts pairing
(`POST /api/ownership/pair/start`, open to anyone, refused in a dev bridge
that needs none), shows a six-digit code and polls with a 64-hex pairing id
only it holds; the owner approves the code (`/api/ownership/pair/approve`,
owner only: the app's Settings › Access; first also `squad pair`, whose key
comes over the same signed socket). The browser then collects an HttpOnly,
SameSite=Strict `squad_owner` cookie once; sessions are hashed, in memory,
end with the bridge and can all be forgotten from Settings. The broker drops
the cookie before passing a request to the worker. Codes expire after five
minutes; at most 20 wait at once. MCP tokens are created and removed in
Settings › Access, which shows the token once inside the client config.
The window shows one quiet line when it can't save: a browser not paired
(with the pairing), Squad's own window without its key (the daemon's reason
and Try again), or a bridge started without keys. Refusals name the way
forward: "Reload Squad" and the pairing for a browser, "reconnect it in
Squad Settings › Access" for anything else, "Quit Squad and open it again"
for a bridge without keys. `check-owner-gate` (d) cases: a browser pairs,
can't approve itself, a wrong code is refused, the cookie arrives once and
saves, a made-up cookie and a forgotten session are refused. These cases
were written with the code, not before it.
`node scripts/check-owner-pairing-browser.mjs` runs it in headless Chrome:
the unpaired line shows, a write from the page gets 401, Pair this browser
shows a code and the `squad pair` command, the owner's approval reloads the
page without the line, and the same write gets 200. Not covered by a check:
the Access section in a browser, and `squad pair` against a
running daemon (built, not run: running it here would reach the person's
installed Squad state).

**MCP: an allow-list, not a refusal list** (amended at the owner's request).
Step (c) first let an MCP token make any write outside a list of refused
routes, so every new route was open to MCP clients by default. Now an MCP
token reaches exactly the writes the control plane's tools make
(`MCP_ALLOWED` in `owner-gate.mjs`), and anything else is the owner's.
Left out on purpose, so those tools answer with the refusal: switching,
restoring or resetting the Squad, uploading an import, and removing a cloud
backup. Still allowed, as today: the operator's abilities and folder routes,
which `caller-process.mjs` keeps refusing to a member's own processes.
`check-owner-gate` reads the control plane's sources and requires every tool
write to be allowed except `DELETE /api/ownership/cloud/backups/:id`; that
case first found two writes missing from the hand-written list
(`DELETE /api/routines/:id/webhook`, `POST /api/backups`). On 6666bd9 an MCP
token's `POST /api/workflows` went through; now it gets 401, as does any
unlisted route.

**What a member that rewrites the app can do.** `/Applications/Autohand
Squad.app` is writable by the person when it was installed by dragging, so a
member with an unconstrained shell can write into it too, where macOS lets
it (below).

- *An ad-hoc local build* trusts the code hashes of the app and sidecar
  binaries as the daemon finds them **when it starts**: trust on first use. A
  member that replaces `squad` or the app binary before the next daemon start
  gets that binary trusted, and the keys. A member that edits the bridge's
  JavaScript in `Contents/Resources/runtime` gets its code run by the daemon
  with the keys on its stdin, whatever the build. Ad-hoc code has no hardened
  runtime, so a copy of the app run with an injected library also passes.
  On an ad-hoc build, the key stops the cheap path and other macOS users, and
  nothing more.
- *A Developer ID release* trusts only code signed by Squad's Team ID with
  Squad's identifiers; a member can't produce such a binary, and the hardened
  runtime keeps it out of the signed app. A rewritten `Resources/runtime`
  still breaks the bundle's seal unnoticed: the daemon does not verify the
  bundle before starting the bridge. macOS 13 and later refuse changes to a
  signed app bundle from an app without App Management permission, which
  would cover a member started by Squad; that was not tried here.
- *Should the daemon refuse an ad-hoc bundle outside development?* No. The
  alternative for the person's local builds is the dev switch, which trusts
  every caller; ad-hoc trust is strictly narrower than that, and refusing
  would leave those builds unable to save. Releases are Developer ID signed
  (the installed 0.1.26 is), so they don't take this path; whether the
  release workflow refuses to ship an unsigned build was not checked. Not done, and worth doing: verifying the bundle's seal
  (`codesign --verify --strict`) before handing a release's bridge its keys.

**Upgrading from the installed 0.1.26** (signed, Team J59GX2DRN2, hardened
runtime: read with `codesign -dv`, nothing else touched). The window must
always be able to save, or say why:

- *A normal update:* the update helper stops Squad's own services before
  swapping the bundle and refuses the update, leaving the old app, if one
  won't stop (`server/mac-update.mjs`). The new app starts a new daemon, which
  mints keys and starts the bridge with them.
- *An old daemon still running with the new app* (a copy dragged over a
  running app): it has no key socket. The new app's start now stops a daemon
  without one, when this build can hand out keys, and starts its own.
- *A bridge running without keys* (started by an older daemon, or before the
  daemon listened): its health answer has no `gate: enforce`, so the daemon
  restarts it with the keys when asked to start the bridge, and `squad serve`
  asks it to.
- *If the window still can't get its key,* it says so in one line with the
  daemon's reason and Try again: "Squad's service isn't running, or is too
  old to hand over its key. Quit Squad and open it again." for a missing
  socket, "This Squad service is not signed..." for an unsigned build,
  "Only Squad's own app can ask for its key." for a refused peer. A page
  loaded before the update gets "Reload Squad" on its next save.

None of the upgrade paths was run against the real 0.1.26: that would touch
the installed Squad and its state. They are reasoned from the code, and the
restart of a keyless daemon and bridge is built and compiled, not exercised.

**End to end on an ad-hoc local bundle** (`scripts/rehearse-owner-key-bundle.mjs`).
Built from this lane with its own bundle id (`ai.autohand.squad.localauth`)
and deep-link scheme, run with its own state folder and HOME, ports
29821-29823, no internet (`sandbox-exec`), the hermetic preload in every
Node process, a local identity fixture and fixture engines. Results:

- the shell started its daemon and bridge; the bridge reported `gate:
  enforce`; `owner.sock` was 0600; nothing from this run listened on
  19821-19823 (the installed 0.1.26 kept them, untouched);
- **Squad's window saved:** its own `POST /api/status/snapshot`, sent only by
  the web page, wrote `web-status.json`, so the webview got the owner key
  through `squad_owner_key`; the onboarding screen showed no refusal line;
- another program on the Mac read (200) but couldn't write (401, "This
  program can't change Squad...");
- **the bundle's `squad pair`** (since removed: this "success" was the hole
  below) (the ad-hoc sidecar, trusted by code hash)
  got the keys over the socket and approved a pairing code; the paired
  cookie then saved;
- **a process a member's engine started was refused:** the member's turn ran
  in the bundle's bridge, the fixture engine spawned a process that tried to
  make the member unrestricted, and got 401; the saved mode stayed
  restricted;
- **a rewritten sidecar was refused:** `squad` re-signed in the bundle (same
  code, same identifier `squad`, new code hash) got "Only Squad's own app can
  ask for its key."; the original, put back, worked again;
- **Quick Chat opened** (Window › Quick chat…, through the accessibility
  menu) and rendered the member's conversation from the bridge. Sending
  from it was not exercised: the window wasn't reachable for background
  input, and foreground typing failed against the menu-bar panel.

Not exercised end to end: a message sent from Quick Chat, the Computer Use
consent dialog (the native key path), and anything on a Developer ID build.
The release build of `src-tauri` on this Mac needed
`CARGO_PROFILE_RELEASE_BUILD_OVERRIDE_STRIP=false`: with stripping, the
proc-macro dylibs came out unloadable ("mis-aligned LINKEDIT string pool"),
which has nothing to do with this change.

**The bundle's seal, before keys.** Before a bridge is given keys, the
daemon runs `codesign --verify --strict` on its own bundle (at start and
before every bridge start). If any sealed file changed, it gives no keys to
the bridge or to anyone, and the socket answers "Squad's app files were
changed after it was signed, so it won't hand out its key. Reinstall Squad
from autohand.ai." On the ad-hoc bundle, changing one JavaScript file in
`Resources/runtime` gave: bridge gate `locked`, the bundle's own `squad pair`
refused with that sentence, writes 401, and the window's line "Nothing can be
changed right now. Squad's app files were changed after it was signed...",
which is also how a release would refuse. Putting the file back restored the
seal and everything above passed again on the same bundle. A unit test signs
a small bundle ad-hoc and breaks it the same way. Not covered: a file changed
after the bridge started and before its next start; code macOS itself will
load from a broken bundle.

The first tampered run showed a real lockout: the window sat on "Starting
Squad…" forever. The app's own key lookup held its lock while asking for a
new key, which locks it again, so whenever the daemon refused keys a main
thread request deadlocked. It returns now; the Rust test for it fails with
"owner_header deadlocked" on the version before and passes after.

**Running work on upgrade.** Stopping an old daemon already waits for that
daemon's own running work, and stopping it does not stop the bridge, so turns
are not cut off there. The app waits up to a minute; if the old daemon is
still finishing, it writes `owner-handover.json` and the window's reason says
the old service is finishing and that nothing was stopped. The daemon
restarts a bridge without keys only when the bridge has no running run;
otherwise it waits for it (checked every five seconds for up to two hours,
noted in `server.log`) while the window says "it restarts with its key once
running work finishes". Both are built, compiled and unit tested where they
are pure (`an_older_service_still_working_is_named_as_the_reason`); neither
was run against a real 0.1.26 with work running.

**A signature is not a person (two holes found before landing).**

1. *`squad pair` let any program approve itself.* The plan allowed approval
   "in the app or printed by `squad`", so the sidecar could fetch the keys.
   Any process can run a signed sidecar: start a pairing, read its own code,
   run `squad pair <code>`, collect the owner's cookie. The first end-to-end
   run did exactly that from an unprivileged script, and it was recorded as a
   pass; the wrong reading is kept above. `squad pair` is gone, `squad` is no
   longer a peer (Team ID identifiers and ad-hoc hashes), and no command-line
   tool may become one. Approval is the app's window only, which departs from
   what the owner approved.
2. *The signed app could be pointed at another server.* Its address comes
   from settings and `AUTOHAND_SQUAD_OPEN_URL`, so a program could start the
   real app against its own port and have the key sent there by the app's own
   requests or its page (read in the code; not run on the old build). The
   daemon's answer now names its bridge's origin and the app takes the key
   only for that origin; `start-bridge` takes no port; from a bundle the keys
   go only to a script inside it, whatever `AUTOHAND_SQUAD_WEB_SERVER` says.

Rebuilt bundle, same rehearsal: the sidecar has no such command and the
socket refuses a script; the app started against a proxy on another port
made 301 requests to it, none with either key, and said "Squad's service is
at http://127.0.0.1:29821, not http://127.0.0.1:29824...". The unit test asks
from correctly signed code for another origin and gets no key. The member's
refused process was shown on the earlier bundle and by `check-owner-gate`,
not again on this one, which has no scripted way to be the owner.

**Corrections.** The release app carries
`com.apple.security.cs.disable-library-validation` (read on 0.1.26), so "the
hardened runtime keeps a member out of the app's memory" is weaker than
stated: environment injection stays blocked, loading an unsigned library
from a path the app searches is not; not tried either way. The release
sidecar's identifier is `squad`, as assumed, and no longer matters. Read-only
on 0.1.26: its seal verifies in 0.4 s, and the Team ID requirement (with
`squad` still listed then) accepts its app binary and refuses its daemon and
Node.

**Still possible:** a member that drives Squad's window through Accessibility
or Computer Use, or that edits Squad's state or a user-writable bundle before
its daemon checks it; an ad-hoc build's weaker trust; and the person typing a
code a member talked them into.

**Attacked on purpose** (`scripts/attack-owner-key-bundle.mjs`, ad-hoc
bundles of 8639ee6 and of this lane; `check-owner-gate` for the headers).
"Closed" means it worked on 8639ee6 and was refused here, unless it says
otherwise.

| Attack | 8639ee6 | now |
|---|---|---|
| `squad pair` approves its caller | owner cookie obtained | closed: no such command |
| `Authorization: Bearer made-up` on any owner route (approve a pairing, mint tokens) | worked | closed: only a served token's own routes pass, and the worker checks it there |
| A made-up `x-squad-vault-token`, `-team-token` or `-computer-token` on the owner's routes beside the tool endpoint | reached the vault write | closed: only the exact endpoint that checks the token |
| The real app pointed at another server (`AUTOHAND_SQUAD_OPEN_URL`) | 95 of 327 requests carried the key, and it worked | closed: 0 of 63 |
| `NODE_OPTIONS` in the app's environment | ran in the bridge and read both keys | closed: a keyed bridge gets a fixed list of variables (and the bridge started normally, `writes: enforce`) |
| `AUTOHAND_SQUAD_NODE`, `AUTOHAND_SQUAD_WEB_SERVER` | not reached on 8639ee6 (the app sets them); the code trusted them | closed in code: only the bundle's Node and script |
| Code changed while Squad runs, then a worker restarts | ran in the worker as `internal` | closed for the worker: the broker checks the seal before each worker |
| **A program that kills the bridge and takes its port** | window and app sent it the key (45 of 63); the key still worked on the restarted bridge | **OPEN**: 8 of 10 requests carried the key, still valid |
| Update hand-off: `autohand-squad --squad-swap-update` installs an unchecked bundle for any caller (inferred from the code, not run) | read | closed for releases: same Team ID and intact seal first (refusal tested; the accepting path is not) |
| **The worker's door token in its starting environment** (`ps eww` shows it though the worker deletes it); with it and the port, any program of this user calls the worker directly and names itself owner or native-confirmed | read, not run | fix written, **not run**: the token comes over IPC only |
| **SIGUSR1 to the bridge or worker** opens Node's debugger on 127.0.0.1:9229, which can read both keys | read, not run | fix written, **not run**: `--disable-sigusr1` from the daemon and to the worker, and a handler that replaces Node's |
| **Telegram pairing code by GET** | read, not run | fix written, **not run**: only the owner is told it; the window sends its key on that one read |
| **A page file changed while Squad runs** | read, not run | fix written, **not run**: a bundle's HTML, JS and CSS are read at worker start, after the seal check, and served from memory |
| **Script injected into the page** | no policy | fix written, **not run**: a content policy; only the page's own files and its one hashed inline script run |
| A routine's webhook address, with its secret, by GET /api/routines | read, not run | **OPEN**: it can start that one routine with text of the caller's |
| Another member's tool tokens: in its MCP servers' environment, and for Codex in the command line | read, not run | **OPEN** for a same-user program, below |

**Why the token and not a Unix socket.** A 0600 socket keeps out other users,
whom the token already keeps out; it does not stop a program of the same
user, which can move the socket file aside and bind its own there. The broker
would then hand it the token and the request while the real socket still
answers at its new name. A port a live worker holds can't be replaced like
that. So the worker stays on a loopback port, and the token is kept nowhere a
program can read: not in an environment, an argument or a file. A worker
without one over IPC refuses to start, since an empty token would match an
empty header.

**Secrets given to children, read one by one.** `AUTOHAND_SQUAD_WORKER_TOKEN`:
moved to IPC. `AUTOHAND_SQUAD_WORKER_CONTEXT`: names, folders and a
credential's hash, no secret; stays. `AUTOHAND_SQUAD_WIN_JOB_PIPE`: a Windows
pipe name, consumed once; Windows has no owner key; stays.
`AUTOHAND_SQUAD_NATIVE_GRANT_TOKEN`: only a bridge without keys uses it, and
its 0600 file is as readable to the same user; stays, worth nothing with keys.
`AUTOHAND_SQUAD_OWNER_KEYS_STDIN`: a flag; the keys are on stdin.
`AUTOHAND_SQUAD_TEAM_TOKEN`, `_VAULT_TOKEN`, `_CONNECTOR_TOKEN` and
`_COMPUTER_USE_TOKEN` are one member's session tokens in its own MCP servers'
environment, where another member's shell can read them and act as that
member until its run ends; Codex also gets them as `-c` arguments, which every
user of the Mac can list. Left open: a file is no better against the same
user. What would close it is accepting a tool token only from a process the
member's own engine started (`caller-process.mjs`), not attempted.

**The page in memory, and its policy.** Between the seal check and the read a
file can still be swapped, so this narrows the gap from the whole run to that
moment; macOS App Management is what protects a Developer ID bundle there (not
tried). Images stay on disk. A checkout keeps reading from disk. The policy
allows any image or media address, since announcements and avatars use them,
so it stops injected script, not a tracking image. Artifact previews now frame
the saved file by address: a `srcdoc` inherits the page's policy and would
have stopped every interactive artifact. Whether the window, Quick Chat, the
Tauri calls (`ipc:`) and those previews all work under it needs a browser and
an app run.

**Library validation. lane/notarize drops `disable-library-validation` and
JIT from the app shell, daemon, analytics and `squad`, and keeps them on Node
and the Autohand CLI. Until that ships, the installed shell still carries
them; no signed build without them had been launched when this was written.

Not a bypass of the key, or judged: *deep links* (`squad://`) only open a
Marketplace dialog, parsed exactly; closed by reading `deep_link.rs`. *Second
instance* only hands over a deep link and focuses the window; covered with
the pointed-at-another-server run. *Devtools*: the `devtools` feature is not
enabled in the release build; closed by reading `Cargo.toml`. *Plugins*:
single-instance, deep-link and opener only, no shell or filesystem plugin;
accepted. *XSS*: the raw-HTML sinks found hold bird faces Squad generates,
artifacts open in a sandboxed frame, attachments are served with `sandbox`,
the connector callback escapes its text; the main page sets no CSP; accepted,
read only, and a CSP is worth adding. *Webview navigation* elsewhere keeps
the key from the new origin (`squad_owner_key` compares origins); accepted.
*Quick Chat* asks through the same command with its own label; accepted.
*Bridge stdin* is read once and closed before anything listens; closed by
reading. *AppleScript, Accessibility, Computer Use on Squad's own window,
including the Settings › Access approval*: a member granted those can click
anything the person can; **accepted, it is the same power as the person**;
no native confirmation step would change that. *Process environment of the
app and daemon beyond the bridge*: the daemon still honours its own
configuration variables; accepted, its keys are in its memory and start a
bridge with a clean environment.

**Changed while running, left open.** The broker checks the seal before a
worker, so worker code changes are refused; but the *page* Squad serves is
read from disk at each load and was not checked (changed since, below), and a change undone in time
defeats any check made at that moment. The window trusts that page, so on an
ad-hoc or user-writable bundle a member that edits `dist/` can run script in
the window, and take the key. macOS App Management protects a Developer ID
bundle from other apps' writes; not tried.

**Port taking is the real gap.** HTTP on loopback has no server identity:
whoever owns the port looks like Squad. Rotating the key per bridge start
would limit a stolen key to that start, but a page loaded from the impostor
can ask for the next one. Closing it needs a different channel: the app
serving its own page (a custom scheme) and talking to the bridge over a
peer-checked Unix socket, or signing each write with the key instead of
sending it, with the page loaded from the app. Not attempted; it changes
how the window loads. Until then the key is only as good as the port.

**Portable and server installs.** Keys need an app bundle: a portable or
server daemon has no seal over its JavaScript, so one signed with our team
gives none (`a_daemon_outside_a_bundle_has_no_keys_whatever_it_is_signed_with`;
before, `own_team_id` alone decided, as lane-notarize noted). Such an install
therefore keeps today's rule, every local caller is trusted (`legacy`), rather
than locking its person out with no app to approve anything; a bundle without
keys stays locked. Scripts and people should not rely on portable being
gated.

## Follow-up: owner-typed turns rest on this key (accepted 2 December, not built)

Lane-dreaming found (ADR-0293) that a member's shell can send the app's
Origin with `personTyped` to `/api/chat` or `/api/queues` and be taken for
the owner typing in the app; ADR-0316's visibility rule has the same limit.
The proof that the window, and not a member's process, sent a request is this
key: minted per launch by the daemon, given only over owner.sock to a peer
whose audit token and signature are Squad's app, handed by Tauri command only
to the main and Quick Chat windows, kept in page memory; never in an
environment, file, URL or argument. The broker checks it and sets caller kind
`owner`, deleting any caller-sent copy.

**Change.** `owner-turn.mjs` and the queue stamp require caller kind `owner`
and gate `enforce`, instead of trusting Origin; Origin, no-bearer and
no-remote stay as extra conditions.

**Coexistence.** An unpaired browser is never `owner`: it chats, its words
are not owner-typed. A paired browser (code approved in Squad's window) is
`owner`. The phone host keeps its own authenticated mark. MCP and served
tokens are never owner-typed. Signed-app gate unchanged; a keyless bundle is
`locked`. Dev, Windows, Linux and portable keep the Origin rule, labelled in
ADR-0293 and ADR-0316 as no guarantee against a member's shell. A short list
of reads (memories, dream lines, other members' chats) answers in full only
to `owner`, chosen by the owner route by route, since each breaks an unpaired
browser's view.

**Sequence.** The pieces on lane/auth-landable first; then this key redesigned
over the daemon and an inherited socketpair (no port to take); then: (2)
owner-turn and queue stamp on caller kind, (3) the owner-read list, (4) tests
from a member-engine child: forged Origin plus personTyped refused, window
accepted, paired browser accepted, MCP refused, phone accepted, and one legacy
case recorded as open, (5) dreaming and recall rerun.

**Honest limits, still open after this**
- Files. A member's shell runs as the person, so it reads ~/.autohand/squad directly: memories, dream lines, conversations, run history. It can also WRITE them: a run-history record marked `typed`, a memory line, a queue file. The key gates the API, not the disk. Only an OS sandbox around engines closes that: deny Squad's state except the member's own home, through the engine gate. That is a separate design with real breakage risk (members with "full access", ADR-0114). It would be the next lane.
- Port takeover. The key is only as good as the port until the socketpair design.
- Accessibility, AppleScript and Computer Use. A member granted those can type into Squad's window. That is owner power by definition.
- Script in the page. The page's content policy (written, not run) is what stops injected text from using the key.
- The key proves the window, not that a human typed: anything Squad's own page sends counts. Today that means only the composer; keep it that way.
- Not covered: Windows, Linux, portable, and any unsigned build.

The OS sandbox around engines is the owner's decision; no work on it here.

## Windows compilation in 0.1.28

GitHub job 151042715871 failed with E0425. The call site of the Unix socket
listener was compiled on Windows, even though the running daemon would
never reach it there. Use the same platform condition as the listener.
Compile the signed helper only for the Mac tests that launch it. Keep
portable key generation tests enabled with `getrandom` in place of
opening `/dev/urandom`. These changes do not introduce a Windows socket
or change which platform can receive desktop keys.

The first Windows run past compilation also exposed a stale test fixture.
The supervision step in job 151238186629 kept waiting after the Rust tests.
The two previous successful Windows jobs (148040191324 and 146387445107)
had taken two seconds for that step, according to the Actions step times.
The direct test launch used the new startup message, but the separate
broker-crash fixture still sent the previous one. Its parent waited for a
child that never started. An isolated Node fork calling `awaitWorkerStart`
refused the old message and accepted the shared fixture message.

Use the same synthetic message for both launches and bound the wait for
the broker's first response to 30 seconds. An unusually slow Windows host
can fail the test at that bound. The local fork checked just the IPC
contract. Only a Windows runner exercises native job supervision.

## Keep the desktop key interface available on Windows

The Windows desktop job in [release 49204280041](https://github.com/autohandai/squad/actions/runs/49204280041/job/151373353996)
stopped at the import of `owner_keys::fetch` in the shell. The runtime
exported the function only on Unix. A build of the daemon alone missed it.

Keep one call site for the desktop. On a platform without the Unix transport
the runtime reports that keys are unavailable. No replacement key is minted.
The existing Windows bridge stays in legacy mode. Giving Windows its own
verified transport remains separate work.

The non-Unix unit test now calls the interface in the runtime test job.
On macOS the focused `cargo test --lib owner_keys` run passed eight tests
with one ignored helper. Windows compilation still needs its CI runner.
