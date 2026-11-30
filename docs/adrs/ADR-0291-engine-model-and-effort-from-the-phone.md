# ADR-0291: Engine, model and effort from the phone, with a fallback that keeps the squad running

Status: accepted, 2026-11-30

## Context

The owner asked to "edit the runtime (harness), model and reasoning effort,
with a fallback so the squad can run" from Squad for iPhone. What existed:

- A member's engine is `agent.harness` `{ id, executablePath, model, effort,
  access }` (`src/lib/harness.js`); the desktop's Harness page and engine
  menu save it through `PUT /api/members/:id/channel-access` with the whole
  member. It was **not** one of `MEMBER_PROFILE_FIELDS`, so it carried no
  revision. `check-team-operations` pinned that deliberately: "canonical
  profile fields converge without overwriting engine configuration".
- Fallbacks (ADR-0155, ADR-0222, ADR-0231) are `agent.modelRouting`, a
  revisioned field. `server/harness/fallback-router.mjs` tries the primary,
  then each fallback, on failures it classifies (quota, sign-in, startup,
  timeout…), cooling a failed route for five minutes. With an empty list it
  runs the primary alone: "with none, the work waits" (Harness page copy).
- The phone already received `members[].engine` (primary, the fallback in
  use, reason, retry time) but only for cooling routes. An engine that simply
  isn't installed showed as the primary answering until a turn failed.
- Contract 0.10/0.11 profile commands did not touch the engine.

Measured in the phone fixture bridge (`scripts/lib/mobile-fixture.mjs`,
`GET /api/harnesses` on this Mac): Autohand Code, Codex, Pi and eight ACP
agents `ready`, Claude Code `setup-required`. Readiness is per machine, so the
checks below choose engines from that catalog rather than assume one.

## Decision

- **Contract 0.13, capability `runtime`** (`server/mobile/adapter.mjs`):
  `member.runtime` (engine, model, effort, fallbacks, which engine answers,
  and every engine with its readiness), `member.runtime.models` (models and
  efforts of one engine, from the model catalog), `member.runtime.set`
  (revision-checked; not receipted, like `member.update`).
- **Validation on the computer** (`PUT /api/control-plane/members/:id/runtime`,
  `runtimeChoice` in `operator-members.route.mjs`): the engine must be in the
  harness catalog (an unknown id is refused, not normalised to Autohand); a
  model must be one the engine reports; an effort must be one that engine and
  model take (per-model efforts first, else `effortLevelsFor`). An engine that
  is **not installed may still be chosen**: that is the owner's case, and the
  fallback covers it. Same engine keeps its pinned executable and access;
  another engine starts without the old executable.
- **The engine is now a revisioned profile field** (`harness` added to
  `MEMBER_PROFILE_FIELDS`). Without it the phone's change was lost twice: a
  desktop window's next turn sent its own copy of `agent.harness`, which won
  in `withSavedMember`, and any later window save wrote it back. With it, the
  newer saved engine wins over an older window's, as fallbacks already did.
- **Fallback order, from what the desktop does:**
  1. the primary;
  2. if the primary refused its *model* (new `model` failure kind in
     `routingFailure`), the same engine on its default model;
  3. the saved fallbacks in order (unchanged router).
  A phone save to a member with **no fallbacks** saves the desktop's
  automatic ones (`automaticFallbacks`: ready engines, one per other company,
  first-party before ACP). Switching onto an engine that is already a
  fallback swaps the old primary into its place (`runtimeRouting`).
- **An unready primary counts as down** in `engineInUse` (readiness
  `not-detected` → `not-installed`, `setup-required` → `setup`,
  `unsupported`), with no retry time, so the desktop header and the phone name
  the fallback answering before any turn fails. A member pinned to its own
  executable is not judged by the catalog's default-path readiness. The phone
  snapshot's `engine` gains `fallback: true` and `inUseModel`.

## Consequences

- **Traded away:** an engine change now bumps the profile revision, so a
  profile edit prepared before it is refused as stale (409) and must be read
  again. `check-control-plane` used to assert the opposite ("prepared profile
  edit rebases on latest configuration" across an engine edit); it now asserts
  the refusal and the retry. `check-team-operations` now expects the saved
  engine to win the merge. The phone's profile editor already rebases on a
  stale refusal; the desktop window learns the new engine the same way it
  learns any newer profile field.
- **Overrides a saved choice in one case:** a member whose fallbacks were
  explicitly cleared on the desktop gets automatic ones back if its engine is
  changed from the phone. The phone has no fallback editor yet, and an empty
  list means a missing engine silently waits, which is what the owner asked to
  avoid. The desktop's Model settings still clear them.
- The router still tries an unready primary once per cooldown (it fails
  immediately with `HarnessNotReadyError`, kind `startup`) rather than
  skipping it from readiness; cheap, and it notices an engine installed since.
- The `model` failure kind is a text match on engine errors ("model … does not
  exist / not supported / unknown", "invalid model"); an engine that words it
  differently still falls back, one step later, through `runtime`/`startup`.
- Members with no fallbacks that are *not* edited from the phone are unchanged:
  a missing engine still makes their work wait, now with a sentence saying so.
- The snapshot asks `GET /api/harnesses` once per phone refresh; readiness is
  cached for five minutes in `registry.mjs`, so this does not spawn engines.

Evidence: `node scripts/check-mobile-runtime.mjs` (new, in `check:mobile`):
pure rules (readiness reasons, `engineInUse` with an uninstalled primary and a
pinned executable, `runtimeRouting` seeding and swapping, `model` failures,
the router trying the default model before the next company), then through a
paired phone on the real fixture bridge: capability, engines with readiness,
models per engine, refusals (unknown engine, unlisted model, wrong effort, ACP
model, stale revision), a save that seeds fallbacks, a switch that swaps, a
stale window that does not undo it, and Claude Code (setup-required here)
reported as `fallback` with reason `setup` in both `member.runtime` and the
snapshot. Also green after the change: check:mobile, check:model-routing
(including the browser fallbacks check), check:member-default-routing,
check:member-profiles, check:member-config, check:control-plane (284),
check:agent-channel-actions, check:team, check:engine-model:browser,
check:member-roster, check:remote, check:server, check:shared-conversations,
check:members-presence, check:member-execution-defaults:browser,
check:member-availability, check:jsx. Phone side: squad-mobile ADR-0026.
