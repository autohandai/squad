# ADR-0301: Model Security is one rule, and saves to another computer are checked

Status: accepted, 2026-12-01. Closes the gaps ADR-0299 left; amends its
decision 10 and ADR-0025 (members on another computer).

## Context

Model Security has no ADR. Its only promise is the panel's sentence: "Holds
this member to one provider, model, thinking level and tool behaviour, for
runs that must not change model", and, off, "the member uses whichever model
is chosen for them". The copy never says "engine". Every provider it offers is
an Autohand Code one, so another engine, or a fallback, is another provider
and model: the promise can't be kept unless those are held too. That is the
reading implemented, and it was agreed before merging; the owner may still take the
engine lock back (the `harness` comparison in `applyModelSecurityToSave`).

ADR-0299 listed three gaps. Reproducing them against c3c770e on an isolated
bridge (`MODEL_SECURITY_CWD=<c3c770e> node scripts/check-model-security.mjs`,
21 of the 24 cases then written fail) found more than three:

- **Engine, model, effort, fallbacks, Model page:** every save was accepted,
  from the window, the phone's runtime route and the member's own
  `squad_set_fallbacks`. The phone's save also seeded fallbacks.
- **The real switch held nothing in the new menu.** Permissions are saved per
  work folder (`permissions.workspaceOverrides[folder]`); ADR-0299's
  `securedModel` read only the base. Its check passed because its fixture set
  the base by hand, a shape the Permissions page never saves for a member with
  a folder. This is the most useful thing learnt here.
- **Turns the bridge starts itself (routines, queued and team work) ignored
  it.** The bridge read Model Security only when no model choice was saved,
  and one always is (`{ mode: "inherit" }`): the fixture turn ran `auto`.
- **Choices that beat it at run time:** a Model page override, the Harness
  page's model, a per-message model, any fallback when the primary failed, and
  a request that described the member differently (it ran on Codex).
- **The thinking level was stored and never applied.**
- **"Hide the model picker in chat"** was read nowhere, as reported.
- A save that left `permissions.modelSecurityEnabled` out turned it off, and a
  save about something else could store one folder's hold as the base, because
  the window sends the permissions of one folder merged.

Members on other computers: the window sent no revision, and it sent *this*
computer's count with its copy of the member, so an old window's copy could
look newer than what was saved there and replace all of it. The window also
never read what that computer had.

## Decision

1. **One module, `src/lib/model-security.js`,** read by bridge and window:
   `modelSecurityFor(agent, folder)` for a turn, `memberModelSecurity(agent)`
   for the member's settings. Engine, model, effort and fallbacks are one
   choice per member, so a hold in any folder the member has holds them. A
   folder the member no longer has does not count: nothing in Permissions
   could turn it off.
2. **Saves are refused in `setAccess`,** the one function every member save
   passes: window, popover, profile pages, phone, MCP, onboarding, another
   computer's window. While it is on before *and* after the save, a changed
   engine, model, effort, fallback list or Model page choice gets 409 and one
   sentence: "Model Security holds Eva to Autohand AI, fixture-moa. Change it
   or turn it off in Permissions › Model Security." 409, not 403, because the bridge-to-bridge
   proxy reads 403 as a bad token.
3. **An agent can't end it. Tried through the real handlers, on e1dfc72, six
   ways worked:** its own `squad_set_member_workspace`, dropping the held folder
   to second place and so running unheld; moving to a folder left unheld; an
   automation in another folder; the operator's abilities tool creating an
   unheld folder; and from a process the engine started, the window's save and
   the operator's abilities route. Now a folder without its own permissions is
   held too, tools can't move the member where the hold differs or create a
   folder without it, and the two routes trace who is calling
   (`server/ownership/caller-process.mjs`): anything an engine started is
   refused with 403 on the window's save and on abilities, folders and engine.
   Tool calls the bridge makes for a member keep their own permission rules.
   **The owner is never locked out.** Turning it off, or changing what it holds
   to, always works, also together with a new engine. Leaving the fields out is
   not turning it off. **Only the person turns it off:** `person` is set by the
   channel-access route, which a Squad window saves through, and never read from
   a body. Every other caller of `setAccess` (MCP tools, a member's own tools)
   keeps the saved hold whatever it sends, and may not drop the folder that
   holds the member, which would have ended the hold without naming it.
4. **A save says what it means to change** (`changed`, new in the window's
   save), so an unrelated save is never refused over a field it merely carries.
   Those fields, and the permissions, stay as saved. Without it the patch, or
   the whole member, is taken as the intent.
5. **Turns follow the bridge's own record** (`applyModelSecurityToTurn` in
   `withSavedMember`): provider, model and thinking level come from Model
   Security, the engine is the saved one, no fallback answers, the request's
   model and effort don't apply. **A held turn that can't be answered fails
   visibly:** the engine's own reason, then "Model Security holds Eva to …, so
   no other engine or model answered. Change it or turn it off in Permissions ›
   Model Security.", in chat, queued and background work. A silent engine ends
   at Squad's first-event watchdog. The reason stays first because sign-in
   and quota handling read it. Saved fallbacks and choices are kept for when
   it is off. `--thinking` is now also sent on live Autohand chats, for held
   members, on `moa` (the only model that takes it).
6. **A member on another engine isn't held**, and the panel says so. Moving such
   a member to Autohand Code is allowed, and from then on it is held.
7. **The window shows what is held instead of controls that would be refused:**
   header menu, composer settings, Harness page, Model page and fallbacks. With
   "Hide the model picker in chat" the held values go too in the menu and the
   composer, and one sentence remains.
8. **Saves to another computer are checked.** `GET
   /api/members/:id/channel-access` answers what a computer has saved, with its
   revision (the fields a save already answered with, same token). The window
   reads it, shows it, and sends that revision with a checked save; `null`
   means "not saved there when I read it". A choice made before the answer came
   reads it first and is refused if what it would replace differs from what was
   shown. Refusals arrive in the same words as local ones (the computer's name
   is no longer prefixed to a 409), and the newer profile is read at once, so
   Retry and Discard are decided against it. A refused choice now stays in the
   controls when the newer profile arrives; it used to be reset without Retry,
   locally too.
9. **Unchecked saves carry the other computer's revision, or 0,** so only what
   was changed is applied there, as for a local member.
10. **An older Squad there:** it can't be read, so the first save from a window
    goes without a check, as before, and is never dropped; the menu says "Saved
    on Old Mac. Squad there is older and may not check for newer changes, so
    update it." Later saves send the revision that save answered with, which
    Squads from 2026-11-05 on do check; the line stays, because such a Squad
    doesn't say it checked.

## Consequences

- **Members who already have it on change on update.** Their fallbacks stop
  answering, so a message fails with a reason when the held model can't answer;
  their routines and background work, which ignored the setting, move to the
  held model; a Model page, Harness page or per-message choice that used to win
  no longer does; and their engine can't be changed until it is turned off.
- **A caller is traced to its process, which is a bar and not a wall.** A
  process that leaves its parent and group (a double fork whose parents have
  exited: tried, it reads as the person), an edit of Squad's files on disk, or
  Computer Use on Squad's own window is not seen. A member with a shell can also
  run another engine's CLI itself. The same OS user owns all of it; keeping a
  member to one model for certain means not giving it a shell. Where the process
  can't be read (Windows, no `lsof`) the caller is treated as the person, so
  nobody is locked out.
- A member settings save costs one `lsof` more: 122 ms for a window, about 250
  ms for an engine's process, measured on a Mac. Tracing every profile save was
  tried first and was wrong: it slowed the window's background voice save enough
  that the person's next choice was refused as stale
  (`check-engine-popover-browser` caught it).
- A process of a member can still post a turn that describes a member with wider
  permissions (`/api/chat`), as before this change. The hold is read from the
  saved record there, so it is not a way out of Model Security; it is a wider
  question about the local API.
- The phone has no permission editor, so it can't turn Model Security off.
- An older Squad on the other computer enforces none of this. The window hides
  its pickers and sends the held model with each message, but its own turns
  there behave as before, and a first stale save there still overwrites.
- A model hold in one folder locks the engine of the whole member. The
  alternative, per-folder engines, doesn't exist.
- **The hold reaches folders nobody said otherwise about.** Permissions are per
  folder, but a folder without its own now follows the member's hold, so one
  switch covers more than the folder it was flipped in. A folder whose own
  permissions say Off stays Off, and removing the last folder that holds a
  member ends it: the Projects page and the composer say both where the folder
  is chosen.
- Setup's folder change saves through the operator route, so it can't take a
  held member out of its folder either, though the person makes it. The message
  says to change Model Security first.
- A 409 no longer names the computer.
- **Not covered:** "Tools", "Only models with native tool calling" and "Only
  with a configured web search" are still written to the member's config and
  enforced by nothing here. Someone at the terminal opened from a profile can
  switch model inside the CLI. `--thinking` was checked as an argument the
  fixture engine received and as an option of the installed CLI's help, not
  with a real model. A restored backup creates new members with permissions
  reset to ask, so Model Security has to be turned on again. The phone shows
  the refusal sentence, but its pickers are not hidden (its own repository). A
  pinned executable path and the access level can still be changed.
- Other places that change a member on another computer (the phone, MCP
  profile edits) still refuse or edit this computer's copy, as before.

Evidence: `scripts/check-model-security.mjs` (38 cases on an isolated bridge
with fixture engines), `scripts/check-model-security-browser.mjs` (11, the real
Permissions switch and chat in Chrome), `scripts/check-remote-member-saves.mjs`
(5 between two real bridges, and 6 with `--browser`), all in
`check:model-security`. On c3c770e's sources the cases above failed
26 of 29, and before the failure cases were added 8 of 9, 4 of 5 and 5 of 6.
The new code's checks, and c3c770e's 26 of the 29 cases written by then, were run under `sandbox-exec` with an empty HOME, a PATH without
real engines, and their binaries, credentials, Keychain and non-local network
denied, and later with stub engines first on PATH that log any start,
after a probe that showed each denial; the first runs had none of that
and relied on fixture engines coming first on PATH. With `REMOTE_HOST_CWD` at c3c770e as the other computer, the notice
and the save in decision 10 passed against a really older Squad.
