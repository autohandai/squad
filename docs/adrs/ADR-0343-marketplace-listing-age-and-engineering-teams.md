# ADR-0343 Show recent listings and group engineering specialists by task

Accepted 2026-12-14. Extends ADR-0253 and ADR-0339.

## Context

The Marketplace exposed a creation date and an edit date. A row with
`data-state="new"` initially looked like a recency signal. Reading
`ListingRow` showed that every listing without an installation receipt got
that value, however old it was. The visible row only displayed the date.
Editing a listing or installing it has a different meaning from introducing
it to the catalogue.

The pre-import query against the Marketplace binding returned 380 members
and 27 teams. The engineering category included broad roles such as Backend
Engineer, a database migration planner and a legacy code refactorer. It
lacked teams for Go, Python 3 and cross-language migration. The requested
seniority range also needed distinct responsibilities within each team.

## Decision

Render “New” beside the metadata for the first 168 hours from `createdAt`.
Recompute from the timestamp when opening a cached result and schedule
expiry while it is visible. Ignore future or invalid timestamps. Install
receipts still own the Added and Update available messages. Do not store
a flag, schedule database cleanup or change the featured rankings. The
public website follows the same rule (autohandai/new-site#120).

Keep one task per specialist in `engineering-profiles.json`. Each task
has an opening question, procedure, acceptance check and failure mode.
Generate the public brief, skill and working instructions from those
fields so they stay consistent. Staff engineers own concrete tests and
patches. Senior Staff engineers check interactions, Principal engineers
own contracts, Senior Principal engineers plan adoption, and Distinguished
engineers lead decisions. These are assignments for the model. They confer
no additional permissions or guarantees of professional experience.

Reference the same members by slug in the team catalogue. The Go and
Python 3 teams each have six people. The other eleven have five each.
Each has a named lead and one shared channel. The engineering-only seed
selects those teams and members without recategorizing earlier batches.
Keep each listing and its first version in the same database request.
The previous fixed batch size could leave the final listing in a batch
without a downloadable document until the next request succeeded.

## Evidence

- `bun run check:marketplace` validates 67 different disciplines and skills,
  one team per new member, all five levels per team, and verified downloads
  of the 13 teams. The existing catalogue checks still cover the 150
  additions recorded in November.
- The browser test originally expected a single result for “golang
  concurrency”. The service correctly returned Kimi and the Go services
  lab because team search includes member roles. The test now checks both
  rows, plus an older agent with a recent edit and no installation receipt.
- The local SQLite rehearsal applied the generated batches twice over the
  preceding seeds. After each application it had 447 agents, 40 teams and
  eight featured listings. A live before-and-after comparison found no
  changes to the existing 407 IDs, content hashes, versions, publication
  status or featured ranks. Public details matched all 80 new hashes.
  The installed bridge returned all 80 plus the nine earlier additions.

## Consequences

A device with the wrong clock can display an inaccurate label. A draft
created long before publication can have a shorter visible window because
the API exposes creation time. Edits never restart it. Older clients can
add the new members before gaining the label.

Changing the shared engineering instructions changes the generated hashes
for the affected members and teams. Updating already published content
requires explicit versioning. An incremental import preserves existing
rows and cannot silently upgrade installed members. The checks verify
the catalogue and packaging. They do not measure a model's performance on
the engineering tasks themselves.
