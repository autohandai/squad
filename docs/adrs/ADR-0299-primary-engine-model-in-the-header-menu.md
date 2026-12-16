# ADR-0299: The primary engine, model and effort in the header's engine menu

Status: accepted, 2026-11-30. Decision 10 and the Model Security and remote
consequences below are superseded by ADR-0301. Amends ADR-0231 (fallbacks in the header's
engine menu); reuses ADR-0291's revisioned `harness` field and swap rule.

## Context

The owner: "i can add fallback to harness -> model but the main one i can't
change in the express way, just via full profile view > Harness and then
change. i want to be able to change from that." Their screenshot was the
Chief of Staff's header menu ("Runs with", an engine select, "Changes apply
to the next message. Personality, model, and permissions stay the same.",
then "If Autohand Code can't answer").

Reproduced on `main` (ef8291a) in a browser against an isolated fixture
bridge (`prepareModelRoutingFixture`, a member with
`employeeType: 'chief-of-staff'`, Autohand Code primary, a Claude Code
fallback). What the menu actually did:

- The engine select opened and listed every engine; choosing Codex changed
  the field to "Codex · Ready" but **saved nothing** (the member was still
  `{ id: 'autohand' }` 2.5 s later). Saving needed a **Save** button at the
  bottom of the menu, below the fallbacks and the Keep working switch, while
  the fallback rows above it save as soon as they change. Save then closed
  the menu without waiting; a failure only reached the window-wide banner.
- **No model or reasoning effort for the primary.** `HarnessSelect` was
  rendered with `showAdvanced={false}`, which hides its model and effort;
  the profile's Harness and Model pages were the only place for them.
- The save went through `updateAgent` → `PUT /channel-access` with no
  expected revision, so a choice made against an older profile was rebased
  silently rather than refused.
- **Below 640 px the engine chip was hidden** (`hidden sm:inline-flex`), so a
  narrow window had no way into the menu at all.
- **An Autohand member's saved engine model was ignored without fallbacks.**
  With an empty list the router runs the turn with no route, and the server
  then resolved the model from the Model page's assignment only. The fixture
  turn ran `auto` after `fixture-fantail` was saved. The Harness page had the
  same hole.
- **The composer kept the old effort.** It copied the saved effort when the
  chat opened and sent it over any later choice from the menu.
- Nothing is specific to the Chief of Staff: the same component renders for
  every member and nothing reads `employeeType` there. No deliberate
  restriction was removed.

## Decision

1. **The primary gets the fallback rows' controls.** The model and effort
   pair of a fallback row is now one component, `EngineModelEffort`, used by
   every fallback row and by the primary (`MemberEngineQuick`): the model
   list is what that engine reports (`HarnessModelSelect compact`: loading,
   "Couldn't list models. It will use its default.", Custom ID, Refresh),
   effort only when the engine and model take levels (`effortLevelsFor`), and
   a model change drops an effort the new model does not take. For an
   Autohand member the list is the member's override provider's, else the
   workspace default's.
2. **Every choice saves at once**, like the fallback rows; the Save button is
   gone (Details still opens the Harness page). "Saving…" shows
   while a save is in flight. Saves queue and the last choice wins; controls
   stay enabled, because disabling a focused select loses keyboard focus. A
   custom model ID is committed with Enter or on leaving the field, not per key.
3. **One save path, revision-checked.** The menu saves with the same
   `updateAgent` member save as the profile pages, which now takes
   `{ checkRevision: true }` and sends `expectedProfileRevision` (the newest
   revision this window has seen, including its own queued saves). The
   bridge's own refusal ("Member profile changed. Read it again before
   applying this edit.") shows under the controls, the choice is kept with
   Retry and Discard, and nothing is overwritten. Such a save does not also
   raise the window-wide banner.
4. **A new engine starts on its default model and effort** (as
   `HarnessSelect` already did), so a model or effort the new engine doesn't
   offer never carries over. Switching onto an engine a fallback uses applies
   ADR-0291's `runtimeRouting` swap: the old primary takes that fallback's
   place, now with its Autohand provider when it was an Autohand route. An
   empty fallback list stays empty here (the phone seeds automatic ones
   because it has no fallback editor; this menu shows the list right below).
5. **An engine that isn't installed can still be chosen** (ADR-0291): the
   menu says "Saved. Until Codex is ready, the fallbacks below answer." (or
   that messages wait, with none), and the header already names the fallback.
6. **The note** now reads "Changes save as you make them and apply to the
   next message. Personality and permissions stay the same." The default
   `HarnessSelect` description says the model starts at the new engine's
   default.
7. **The engine chip shows at every width**, truncating its label instead of
   running under the header actions, and the menu keeps a 16 px gutter
   (`collisionPadding`).
8. **An Autohand member's engine model is what runs, and what is shown.**
   `primaryRoute` already put `harness.model` ahead of the Model page's
   override, but only when there were fallbacks. The server does the same
   without them, and `effectiveModelForAgent` shows it.
9. **The composer follows the saved engine, model and effort** when they
   change, dropping its own per-message choices.
10. **Model Security is kept.** It holds a member to one model "for runs that
    must not change model" (`securedModel`): the menu shows that instead of a
    picker. An engine model does not override it when the member has no
    fallbacks.

## Consequences

- **Traded away:** a choice is live the moment it is made. There is no
  confirm step, so a mistaken click changes the next message's engine; it is
  one more click to undo, which is how the fallback rows already behaved.
- **Validation is the client's, not the bridge's,** on this path. The phone's
  `PUT /members/:id/runtime` checks model and effort against the catalog; the
  desktop save (menu and profile pages alike) does not, so a Custom model ID
  is still accepted as on the Harness page. Routing it through the phone's
  endpoint would have refused custom IDs, refused saves while a catalog is
  unreachable, seeded fallbacks the person had cleared, and refused remote
  members; it was not used.
- **Not done:** a refused save does not fetch the newer profile itself. The
  window learns it from its next channels refresh, and Retry then works.
- **Remote members are saved without the revision check**, since their
  revision is counted on another computer. Not exercised by the check.
- **Model Security gaps left as they were:** the engine itself can still be
  changed, the Harness page can still save an engine model, and with
  fallbacks `primaryRoute` still prefers it. "Hide the model picker in chat"
  (`lockModelSelector`) is saved but read nowhere.
- On an Autohand member whose engine model is set, the Model page's
  override no longer changes the effective model shown there, because it did
  not change what ran once there were fallbacks. Clearing the engine model (Engine default) gives
  the override back.
- The model and effort pair is small selects, not the effort slider
  DESIGN.md asks for elsewhere: the header menu's compact rows already used
  selects for fallbacks (ADR-0231) and the primary now matches them.

What the first version got wrong: its check passed by reading the saved
profile, never a turn, so it missed the ignored Autohand model and the stale
composer effort, and this record claimed both worked. The check now sends
turns and reads what the fixture engine received. It also focused list options
from script and called that keyboard; the first engine choice is now typed and
Tab reaches the model. Its first effort assertion survived removing the fix
until it reloaded the chat first.

Evidence: `node scripts/check-engine-popover-browser.mjs` (new, in
`check:model-routing`). On main's sources: exit 1 at the note. With only
main's `server.mjs`: exit 1, the turn ran `auto`. Without the composer sync:
exit 1, the old effort was sent. With the change: exit 0, covering keyboard
engine choice and Tab to the model, immediate saves, model and effort received
by the turn, one save for a custom ID, no carry-over, the fallback swap, a real
stale refusal and a Retry that then saves, a failing model list, Model
Security, and 390 px. "Not installed" is simulated in the catalog the window
reads. One run failed at the custom ID step and the next passed with no
product change; the suspected cause, focus returning to the list trigger and
blurring the half-typed field, is fixed, and the four product runs after it
passed. Also exit 0: `check-model-routing`, `check-model-routing-bridge`,
`check-model-fallbacks-browser`, `check-mobile-runtime`,
`check-control-plane`, `check-jsx-imports`.

## Closing the list during typeahead, 2026-12-16

The [December 15 release](https://github.com/autohandai/squad/actions/runs/49453526116/job/152233024877)
stopped on a null `focus` in the engine menu browser check. A pending voice
save and the engine change both looked like possible sources of a re-render.
Typing just `c` and pressing Escape in the same browser turn reproduced
the exception even with both saves out of the picture. Waiting 40 ms before
Escape hid it. Radix Select 2.2.6 schedules focus on the matched option
with a timer. Closing the list clears the option's ref before the timer runs.

Trying Select 2.4.4 alone removed the null access but failed to return focus
to the picker inside the existing popover. Keep the current Radix versions
together and use a Bun patch to skip the delayed focus when its target has
unmounted. This covers both module formats, including other Select lists.
The patch is tied to 2.2.6 and must be retired when a coordinated upgrade
passes the same keyboard check.

`node scripts/check-engine-popover-browser.mjs` now dispatches both keys
in one turn. It failed on the original null access and passed with the patch,
including the focus, unchanged assignment and subsequent keyboard selection
checks. The test still fails on any uncaught browser error.
