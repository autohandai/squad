# ADR-0370: Members built around public agent projects, and software factory teams

Date: 2026-12-31. Status: accepted (owner request).
Extends ADR-0246 (marketplace), ADR-0243 and ADR-0271 (bird cast and art).

## Context

The owner asked for every bot on botrepos.fun, and those in an article about
an eight-station "software factory", as Squad members with pictures in our
three styles, plus factory teams, in the Marketplace.

What was there, read on 31 December 2026:

- botrepos.fun lists 237 GitHub projects in 20 categories and six "squads".
  They are projects, not bots: a name, a sentence and a link. The article
  names its bots and what each does. Neither publishes instructions.
- The live Marketplace held 501 members and 55 teams.
- The bird cast had 306 species, all of them used by earlier members.

## Decision

**A member is a job, not a project.** Each profile is written from scratch: one
question to ask first, a method, what to hand back, a mistake to avoid and
where to stop. The project is the tool the member may use, named and linked
with its licence and the line "Autohand is not affiliated". No text is copied.
Profiles live in `project-profiles.json` (229) and `factory-profiles.json`
(27); `project-seeds.mjs` turns them into seeds.

**Eight projects have no member of their own.** Six are catalogues for one
other product that repeat each other; their use is covered by the members
built from similar catalogues. Two are held back: a travel plugin whose own
notice says search is suspended, and a workspace that competes with Squad,
where a neutral comparison from us would not be believable.

**Teams use only this set** (18): twelve software factories, from a
three-member starter to the full line, and the site's six squads. Two people
who build never judge; the judge sees the order and the result, not the
builders' reasons. No factory runs on a schedule until its owner sets one, and
merging needs a yes.

**Every member has its own bird.** The cast grows by 258 to 564, each with a
composed face and painted flat, 3D and clay pictures. Two of the 258 belong to
the members held back.

**Pictures come through the codex CLI**, five at a time, each request carrying
three installed birds of the style as references. `build-bird-cast.mjs
generate` replaces the call to a bridge script outside this repository.

**`--projects-only`** selects this set for an import that touches no existing
listing and no featured order.

## Evidence

- Commands and settings quoted from memory in the profiles were searched for
  in each project's source. All were found; Umami's `data-domains` is in its
  documentation repository, not the main one.
- `check-marketplace-seeds`: 756 members, 73 teams valid. No id in the new set
  matches one of the 556 live listings.
- The first image runs started every Codex plugin for each picture and took
  this Mac to a load average of about 51. With plugins and apps off for these
  runs, an image costs about 1.4 s of processor time.

## Consequences

- Squad 0.1.29 and earlier draw an unknown bird as the kiwi. The new members
  install and work there, but share that face until the next release.
- The image model was requested as GPT Image 2.6. The tool has no model
  selector and does not report what it used, so this cannot be confirmed.
- The profiles were reviewed by reading and by checks, not by running each
  member against its project. Projects change; a command may stop working.
- Licences are as GitHub reported them on the day. Where it reported none, the
  page tells the reader to check before use. One project allows
  non-commercial use only, and its page says to confirm the terms.
- The masters of the first 306 birds are no longer on this Mac. `install` now
  keeps an installed bird whose master is missing instead of dropping it, so
  those pictures cannot be re-exported at another size.
- The app grows by about 22 MB: `public/avatars` went from 25 MB to 47 MB.
