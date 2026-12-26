# ADR-0355: The fallback menu keeps its pickers, and says why a list is missing

2026-12-26

## Context

The owner could not change the models of a member's fallbacks from **Runs with**
in the chat header. Two rows (Codex, Claude Code) looked normal and two (Auggie
CLI, Cline) were greyed out at "Engine default". Rows were unevenly spaced and
the readiness line wrapped over three lines with a build hash.

There were two causes, and the first one found was the smaller.

- **Greyed rows.** Squad asks an ACP agent for its models by starting it. When
  that failed the answer was "this engine has no model choice", which disabled
  the picker and gave no reason. On the owner's Mac Auggie needed a sign-in and
  the installed Cline rejects `--acp`.
- **Normal rows.** That did not explain rows 1 and 2. The compact picker drew
  the current choice in a plain `<span>`, not `SelectValue`. Radix places an
  item-aligned list by measuring that element, and without it never places the
  list: in a 1013 px window it opened at y=1013. The browser checks missed it
  because they chose options from script, which works on a list nobody can see.

## Decision

- The compact picker always renders its choice through `SelectValue`.
- A list that could not be read is not a missing choice. The picker keeps
  Engine default and Custom model ID, with one line that says why in words the
  person can act on ("Sign in with `auggie login`…"). Only an engine that
  answered and reported no models "chooses its own model".
- The server accepts a model for an ACP agent when that agent lists it.
- Two lines per fallback on one grid, equal control heights and gaps, one line
  of readiness without the build hash.
- The browser check uses real mouse clicks and compares edges and gaps.

## Consequences

- `check-engine-popover-browser` fails on the old code at the first mouse step.
- An ID typed for an engine whose list can't be read is not checked until the
  engine runs; the engine then refuses it and the next fallback answers.
- A phone still shows every ACP agent as choosing its own model. That gate is in
  the phone's own contract and was left alone.
- Squad does not sign in to Auggie or update Cline. The menu only says so.
