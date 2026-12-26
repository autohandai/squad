# ADR-0362: Folders are found, listed and removed where you chat

Date: 2026-12-27. Status: accepted. Builds on ADR-0116, ADR-0120, ADR-0361.

## Context

"In the folder ~/…/dar-web-cli/ put the article in draft" got "I can't reach
that folder … note the path is dark-web-cli … start a session with that folder
added". Nothing offered to add it. Four gaps, besides the blocked tools of
ADR-0361:

- A path that doesn't exist was skipped without a word.
- The card that offers a folder only knew Claude Code's refusal text.
- For a member that acts on its own but may not leave its folders, the window
  left the folder to the bridge, and the bridge refused it silently.
- The composer's folder list could add folders but not remove them, and held five.

## Decision

- A missing path means the one folder with nearly the same name beside it: one
  typo for names of four to seven letters, two for longer. A tie or a missing
  subfolder means no guess. The member is told which folder is meant.
- With full control the folder is added and listed, as before. Otherwise Squad
  asks, and asks for the folder that exists.
- A reply that says it can't reach a folder gets Allow and continue under it,
  on every engine. Members can also ask with a `folder` block. Only folders
  that exist inside the home folder are offered.
- The list in the composer removes a folder in one click (never the last one;
  one held by Model Security is removed on the Folders page, which says what
  ends) and offers Documents, Desktop, Downloads, Developer and Projects.
  Onboarding offers them too. Squad opens the folder at that moment, so macOS
  asks then and a refusal is explained.
- Giving a folder doesn't move where the member works. The limit is 12.

## Evidence

`check-folder-access-browser.mjs` types the owner's sentence, reads what the
engine received, and checks the saved folders after giving and removing.

## Consequences

- Refusals are recognised in English. Other languages rely on the `folder` block.
- A guess can be wrong for a folder the person meant to create. The reply says
  which one was used, and it can be removed.
- Naming a folder again after removing it gives it again.
- In channels a named folder isn't added by itself; the offer appears after a refusal.
- The guard on private folders (`sensitivePaths`) still applies to automatic
  adding, not to a folder the person gives by hand.
