# ADR-0352: An update reopens the Squad folder, not the owner's data inside it

Status: accepted, 2026-12-24
Amends: ADR-0150 (macOS update replacement and recovery)

## Context

On 24 December the owner updated 0.1.27 to 0.1.28 and got setup, "Nothing can
be changed right now", and then "Squad's required port 127.0.0.1:19821 is
occupied by another service". No data was lost. What was on the Mac:

- `ps eww` on the running bridge: `AUTOHAND_SQUAD_HOME` was
  `~/.autohand/squad/owners/<owner>/datasets/<dataset>/state/owners/<owner>/datasets/<other>/state`.
  Squad was running inside the owner's own data, two levels deep for its worker.
- The owner's data in `datasets/<dataset>` still had 5 channels, 13 threads, 41
  messages and 26 agent folders. The nested folder was created at 10:55:11.
- `install-diagnostics.json`, 10:55:07: "A Squad service did not stop. The
  current app was left in place." The plan was written at 10:54:57.

Two causes, one after the other:

1. The updater waited 10 seconds for each service. The bridge gives its worker
   10 seconds to stop and up to 5 more to clean up its processes, so a busy
   Squad could not make it. This one finished in the second it was given up on.
2. The update is asked for from the owner's private worker. Its environment
   names the owner's data folder as `AUTOHAND_SQUAD_HOME`. The helper inherited
   it, and macOS `open` hands its environment to the app it opens. The app took
   that folder for the Squad home, found no squad there, and showed setup.

The second does not need the first: a successful install reopens the app the
same way. Opened from the Dock, Squad used the right folder but met the nested
bridge on its port, and rightly did not stop a bridge it could not identify.

## Decision

- The helper is started with an environment that names the outermost Squad
  folder and none of the worker's own variables (`desktopLaunchEnv`).
- The desktop app does the same repair first thing in `main`
  (`launch_environment.rs`). An update is carried out by the helper of the
  version being replaced, so without this, updating from 0.1.28 would still
  open the wrong folder. It also covers a member that runs `open` itself, and
  brings back a Squad that is already nested.
- The updater waits up to 30 seconds for each service.

## Consequences

- A Squad still nested on 0.1.28 is right again after its next update.
- Work done in a nested Squad stays on disk in the nested folder but is not
  merged into the owner's squad. Nothing deletes that folder.
- When the port is held by a nested bridge, 0.1.28 still only says so; the
  person has to stop it. This version cannot get into that state by updating.
- The app now ignores a deliberately set `AUTOHAND_SQUAD_HOME` that points at
  `owners/<x>/datasets/<y>/state`. Nothing uses that on purpose.
- `check:mac-update` runs the real helper and the real `open` against a small
  fixture app and reads the environment it got. It needs a Mac and a built app,
  so CI covers the two repairs separately (`check:update-flow` and a cargo test).
