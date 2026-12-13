# ADR-0311: A running bridge keeps its secrets

## Context

Programs a member starts run as the same user as Squad. Reading the code for
the local API's threat model found that Node, by default, opens its debugger
on 127.0.0.1:9229 when it gets SIGUSR1. Any program of the same user may send
it, and a debugger runs code in the process: in the bridge and its worker that
is every token and session they hold. Nothing in Squad turned it off.

The second: the broker passed the worker's door token in the worker's starting
environment. The worker deletes it on start, but `ps eww` still shows the
starting environment to the same user. The worker listens on a loopback port
and that token is its only check, so a program could skip the broker and set
the headers only the broker may set.

Evidence: found by reading; not reproduced when this was written.
`scripts/check-bridge-secrets.mjs` is written to fail on the code before this
change. It has not been run either way, and the Rust line is not compiled.

## Decision

The daemon starts the Node Squad ships with `--disable-sigusr1`, the broker
gives its worker the same flag where that Node has it, and `server.mjs` takes
the signal with its own handler.

The worker's token goes over the IPC channel with `ownership-start`, and
nowhere else: no environment, argument or file. A worker given none refuses to
start, since an empty token would match an empty header.

The worker stays on a loopback port. A 0600 Unix socket would not stop a
program of the same user, which can move the socket file aside and bind its
own there; the broker would then hand it the token and each request while the
real socket still answers at its new name. A port a live worker holds can't be
replaced like that.

Three places because none covers all starts: the flag closes it from the first
instruction, but Node before 22.14 refuses an unknown flag and would not
start, so it goes only to the Node we ship (22.23.1 in `release.yml`). A
bridge started by hand or on another Node has the handler alone.

## Consequences

- A bridge without the flag is open from its start until `server.mjs` runs its
  first line after its imports.
- That the handler replaces Node's own is an assumption until the check runs.
- `node --inspect server.mjs` still works for development; sending SIGUSR1 to
  attach to a running one does not.
- `AUTOHAND_SQUAD_WORKER_CONTEXT` stays in the environment: names, folders and
  a credential's hash, no secret.
- Left open: a member's own tool tokens are in its MCP servers' environment
  (for Codex, partly in its arguments, which every user of the Mac can list),
  so another member's shell can act as that member until its run ends.
- Engines and MCP servers Squad starts are not covered. A locally staged
  bundle whose Node is older than 22.14 would not start.
- This is not a wall between same-user programs: their files, and Squad's, are
  still readable by each other.
