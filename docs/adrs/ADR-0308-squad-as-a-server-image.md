# ADR-0308: Squad as a self-hosted server image

Status: proposed, 2026-12-01. Nothing is built. The decisions listed under
"Waiting for the owner" are open, and the design below changes with them.
Depends on ADR-0303 and ADR-0305 (on `lane/local-auth` when this was
written, not merged).

## Context

The owner asked for Squad to be offered "as well as a server with all
requirements to run like we have running here". There is no image today. The
nearest thing is the portable archive, which the README lists for "Servers,
no desktop", and the Computers page tells people to run `squad serve` on one
(ADR-0282).

Everything below was read on main 709da4e and `lane/local-auth` cbaeb45. No
image was built, no container started and no attack tried, so each
statement about behaviour is from the code unless it says otherwise.

### What already stops or blocks a server

- **A published port shows nothing.** The broker treats a peer that is not
  loopback as another computer: ownership routes and pages answer 403, and
  the remaining API needs a served token (`server/ownership/broker.mjs`).
  Safe, and unusable as a product.
- **Anything in front of it is the owner.** A reverse proxy, a sidecar that
  forwards a port, `tailscale serve` or `ssh -L` makes every request loopback.
  The context id is readable by any loopback caller, so the caller then has
  the owner's API with no sign-in. Origin stops browsers only; main does not
  check Host.
- **ADR-0305 does not change that on Linux.** Its gate is `legacy` there,
  which allows every write, because Linux has no code signature to tell
  Squad's own window apart. It also leaves reads open to the context id,
  which is right on one person's Mac and wrong on a network.
- **Members are the container's user.** They reach loopback, and can read
  Squad's state, the engines' logins and the vault's key file.
- **Stopping stops work.** SIGTERM pauses goals and stops turns
  (`stopManagedRuns`) and kills the worker after 10 seconds. It does not wait
  for a turn to finish.
- **One host setting drives two services.** `AUTOHAND_SQUAD_HOST` is the web
  host and the daemon's own API host, so opening the first opens the second.

### What runs headless on Linux

| Part | Server | Why |
| --- | --- | --- |
| Daemon, analytics, `squad` | Needs work | Linux x64 is in CI and release; Linux arm64 is in neither. A build without the tray exists as a Cargo feature choice, not compiled here. `squad serve` detaches, so a foreground mode is needed. |
| Bridge and web app | Runs, unreachable | Above. |
| Autohand CLI | Yes | Linux x64 and arm64 targets, checked by SHA-256. |
| Codex, Claude Code | Installed, yes; sign-in needs work | Squad starts their sign-in with stdin ignored, so a step that asks for a pasted code cannot finish. An API key in the environment is detected. |
| ACP engines | Expected | Fetched by `npx` at run time. Not tried. |
| TurboVec | x64 yes | Inside the daemon binary, Rust dependencies only. arm64 untested. |
| Vault, connector secrets | Yes, weaker | No secret service, so a 0600 key file. |
| Autohand sign-in | Expected | Device flow. The token is plain text in `config.json`, as on the Mac. |
| Phone | Relay only | The relay dials out. The local-network listener binds every address and would advertise the container's. |
| Connector sign-in | Partly | The callback is the bridge's loopback origin. |
| Telegram, routines | Yes | Outbound. Webhooks into routines need the public listener. |
| Feedback screenshots | Optional | The only use of a browser found; its absence is handled. |
| Computer Use | Not in v1 | Linux drivers are pinned for both architectures, but there is no display and the consent needs Squad's native app. |
| Window, tray, Quick Chat, dictation, iCloud, Open in Terminal, Reveal, desktop notifications, in-app update | No | Desktop only. Hidden, or "Not available on a server". |

## Decision (proposed)

1. **No image is published before a server gate exists.** Not behind a
   warning, and not "bind it to 127.0.0.1": on a shared machine every local
   user can reach that.
2. **A gate mode named `server`,** chosen explicitly, never inferred, refusing
   to start half configured. It has its own listener, on which the peer's
   address grants nothing and loopback is as untrusted as the internet. Reads
   need a session too. Before a session there is health, the claim page and
   its static files.
3. **The first owner claims the server once.** The claim secret is stored
   hashed, lasts 15 minutes, works once and is rate limited. It comes from a
   command run as uid 0 in the container, over a socket that accepts only
   peers whose kernel-reported uid is 0 (`SO_PEERCRED`), or from a secret file
   members cannot read. It is never written to a log: a member with the same
   uid may be able to read the main process's output. The claim pins the
   Autohand account that owns the server.
4. **Browsers hold a session cookie:** `__Host-`, Secure, HttpOnly,
   SameSite=Strict, stored hashed, expiring and revocable. A further browser
   is approved from one that is already signed in, with ADR-0305's code.
   Losing every browser means claiming again as uid 0. Approval by a command
   a member could run stays out, which is ADR-0305's lesson.
5. **Phones and programs keep their own proofs.** A phone pairs through the
   encrypted relay and is approved in a signed-in browser. MCP and served
   tokens keep their narrow routes. No API token carries owner power.
6. **One public address.** `AUTOHAND_SQUAD_PUBLIC_URL` is matched exactly in
   Host and Origin, Origin is required on writes, and forwarded headers are
   ignored unless a proxy is named. TLS is the operator's proxy or private
   network; plain HTTP is for localhost only.
7. **Members run as another uid.** `squad` owns state, keys and the bridge;
   `member` owns engines and workspaces. A small launcher starts every engine.
   Engine starts do not share one path today: Claude Code from 2.1.296 is
   spawned directly in `server/harness/claude-sdk.mjs`, and the Autohand SDK
   and sign-in starts need auditing. One uid per member is later, because the
   members share the engines' login folder.
8. **The image holds only what may be redistributed.** The Claude Agent SDK
   and Claude Code are proprietary, so they are installed at first run, after
   the owner accepts, pinned and checked, into a volume. Codex uses the same
   installer, its licence to be confirmed. Credentials never enter an image,
   a layer or a build argument.
9. **The image:** Debian slim by digest, with the Rust binaries built on that
   base; Node at the release pin; the release's web bundle; the pinned CLI;
   git and an SSH client. Read-only root, capabilities dropped except those
   the launcher needs, no Docker socket, volumes for state, engines,
   workspaces and secrets, one authenticated port. Health means alive; a
   separate answer means ready. amd64 and arm64.
10. **Stopping drains.** The server refuses new work, waits a set time for
    running turns, then stops them as it does today.
11. **Moving between a Mac and a server uses the portable backup** (ADR-0194),
    not a copy of the volume: it leaves out credentials and checkouts and
    restores routines paused, so two Squads don't both run them.
12. **CI builds and tests the image on pull requests without publishing.**
    Publishing is a separate job behind an environment with required
    reviewers, off until the owner picks a registry. The signing and
    notarization jobs are untouched.

## Waiting for the owner

| Question | Recommended |
| --- | --- |
| Publish before members have their own uid? | No |
| Registry | GHCR |
| arm64 in v1 | Yes |
| TLS | The operator's proxy or Tailscale |
| Product telemetry | Off: no ingestion key in the image |
| Proprietary engines | Installed at first run, with consent |
| Support exposure to the public internet in v1 | No, private networks only |
| Plan and licensing for a server | The owner's call |

## Phases

Estimates, not measurements.

- **P0, 2 to 3 days:** foreground server with draining, tray-less builds for
  both architectures, Dockerfile, hermetic checks. Not published.
- **P1, 5 to 7 days, after ADR-0305:** the server gate, claim, sessions,
  public address, desktop-only settings hidden. Its checks are written first
  and must fail first: a proxy on loopback, rebinding, CSRF, forged headers,
  a member reaching for the owner.
- **P2, 4 to 6 days:** the uid split, engine installer, sign-in without a
  local browser. v1 is P0 to P2.
- **P3:** passkeys, a uid per member, egress policy, Helm, Computer Use on a
  virtual display.

## Alternatives considered

- **Ship the portable archive in a container now.** Either nobody can reach
  it, or whoever reaches its proxy is the owner.
- **Leave authentication to the operator's proxy.** A member's process in the
  container goes around it on loopback.
- **Share a password through the environment.** Processes of the same uid can
  read it there, and it ends up in compose files.
- **Print the claim code to the log,** as many self-hosted products do. Logs
  are collected, and a member may be able to read them.
- **Alpine.** The daemon and the engines' Linux builds are used on glibc today.

## Consequences

- **Not promised, whatever ships:** that members are isolated from each other;
  that the engines' logins are hidden from members, which must use them; a
  sandbox against kernel bugs; several people with separate rights; safety
  for untrusted code or prompts; or that a member cannot send data out, since
  egress is open.
- **The launcher costs a capability.** Changing uid needs SETUID, SETGID and
  KILL in one small program, which then has to be reviewed as the boundary.
- **`docker exec -u 0` is owner power,** as is access to the host. On
  Kubernetes, where exec runs as the container's user, only the secret file
  works.
- **The owner signs in again on a server** to each engine and connector; a
  Mac's logins are not carried over.
- **Connector sign-ins that accept only a loopback callback,** Google's
  installed-app client expected among them, need an SSH forward on the same
  port or another client.
- **Several Squads stay separate.** Each has its own data on the same account;
  Computers lists those using the relay, with no merged view. One Telegram
  bot token on two Squads is expected to conflict, and account profile sync
  across two running Squads was not checked.
- **Found on the way, and not this record's to fix:** the broker passes the
  worker's token in its starting environment
  (`AUTOHAND_SQUAD_WORKER_TOKEN`). The worker deletes it, but ADR-0303 saw a
  deleted variable still shown by `ps eww`. The worker checks only that token,
  while ADR-0305's gate is in the broker, so a same-user process that reads
  the token and finds the port can probably go around the owner key. Read, not
  tried; handed to `lane/local-auth`. P1 waits for its answer.
- **Also noticed:** desktop releases already include the Claude Agent SDK
  library (`scripts/stage-claude-sdk.mjs`), whose licence reads "All rights
  reserved". Whether that is permitted is a legal question not answered here.
- **Not searched exhaustively:** seat or plan checks, which were not found,
  and every host Squad calls.
