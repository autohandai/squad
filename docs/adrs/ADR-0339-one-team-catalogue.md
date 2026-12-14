# ADR-0339 Use Marketplace for ready-made teams and members

Accepted 2026-12-14. Updates ADR-0118 and ADR-0246.

## Context

New team offered four Marketplace suggestions and a separate Templates link.
The latter opened six bundled teams that could not be found as individual
specialists. The bridge and browser each shipped the files. The two entry
points had different previews and import rules.

The offline label initially looked like a client cache issue. In production,
`GET /v1/marketplace/categories` succeeded but home, listing and search
returned HTTP 500. Inspecting `pragma_table_info('listings')` and
`sqlite_schema` on the Marketplace binding showed that migration 0003 was
missing. Categories only groups by category and kind. Listing reads also
need `connectors` and search records counts in `search_queries`. After
applying that existing migration, the same requests returned HTTP 200.

## Decision

Keep one published catalogue. Make the six teams refer to 21 specialist
seeds by slug so a team and its members share one source. Keep the lead,
channel and roles. Explain optional connections and schedules in the
listing. Use the existing validated Marketplace import path. Retire the
built-in file list, browser bundle, dialog, menu and `/api/teams/templates`.
Keep the separate private file import and export flow.

The `--crew-only` seed path inserts the new records with stable identifiers
and leaves editorial placement alone. Two local applications over the
previous catalogue left 371 agents, 27 teams and eight featured entries.
For the production rollout we checked the new identifiers for conflicts,
applied the insert batch once and compared all 27 public detail hashes
against `crewTemplates()`. The home response returned the same totals as
the local fixture. `bun run check:marketplace` exercises search, verified
fetch and document equality against an isolated Worker and D1. The
in-app browser check follows Load more past the first 24 teams.

### Standalone members for the remaining presets

An exact title comparison of `roleTemplates` in `src/lib/member-profiles.js`
with `readSeeds()` after the team migration found matches for eight of the
17 built-in roles. Several nearby roles had narrower jobs. A mobile crash
triager, for example, does not cover building offline support. We added
the remaining nine as individually installable members. We wrote a public
brief and a task-specific skill for each. Only the role titles came from
the preset list. The batch contains no personal profiles or starter memory.

`--presets-only` keeps this addition separate from team membership,
the November category draw and featured order. Applying its generated
statements twice to a local SQLite copy of the preceding seed catalogue
left 380 agents, 27 teams and eight featured listings. The live comparison
of listing IDs, versions, content hashes, publication status and featured
ranks matched all 398 earlier rows. All nine public details matched the
generated hashes and appeared in the installed client's first page.
`bun run check:marketplace` searches by role and checks each downloaded
document. The in-app browser check also finds Iara by “Chief of Staff”.

## Consequences

The old bundled catalogue was available without a service. Browsing can
now use the Marketplace cache offline, but adding requires a verified
download. Marketplace listings cannot provision executable schedules or
connector credentials. Owners set those up themselves. Existing teams and
private team files are unchanged. Obsolete clients using the removed route
need the new catalogue. Future rollouts must check a real listing and search
alongside the category count.

The Marketplace profiles have their own instructions and skills. Changes
to a built-in role will need a separate editorial review to carry over to
its published member. Adding a member does not replace an existing hire.
