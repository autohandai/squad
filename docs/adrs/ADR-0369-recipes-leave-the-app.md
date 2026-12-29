# ADR-0369: Recipes leave the app

Date: 2026-12-30. Status: accepted (owner request).
Supersedes ADR-0259. Ends the recipe rule in ADR-0316.

## Context

The owner: "remove the concept of recipies from the ui across the app, this
functionality was replaced with marketplace".

Recipes appeared in six places: a button in Inbox, suggestions above the
composer, a row in the chat options, a section on every member's profile, the
launch dialog, and an outcome panel on a work record. Members also had
`squad_save_recipe` and an instruction to save repeated work, whose answer was
"Saved under Recipes". On the owner's Mac no `recipes.json` was found: the
feature dates from 19 November and nothing had been saved.

## Decision

- All six places go, with the five starters, the spotter
  (`recipe-observations.js`) and their copy.
- The two member tools and their instruction go too. Left in place, a member
  would point the person at a page that no longer exists.
- `list_recipes`, `run_recipe`, the recipe entries in a connected app's slash
  menu, `/api/recipes` and its store go as well. The first version of this
  change kept them, so that apps calling them would not break; asked, the owner
  chose to remove them. The unused `recipeId` on a run goes with them.
- `scripts/check-recipes.mjs` fails if any file in `src/` or `server/`, or any
  member tool, mentions recipes again.

## Consequences

- Squad no longer suggests repeated work. The Marketplace offers members and
  teams, not saved requests; routines and taught tasks are the closest match.
- An existing `recipes.json` is left on disk, unread. Nothing deletes it.
- Work started from a starter keeps its record but loses the evidence
  checklist.
- A connected app or script that calls the two tools gets an unknown-tool error.
