# ADR-0344 Browse the past week and cover missing Marketplace workflows

Accepted 14 December 2026. Extends [ADR-0343](ADR-0343-marketplace-listing-age-and-engineering-teams.md).

## Context

The original seven-day label only helped after someone found a recent
listing. The home response includes selected rows from each category, and
the public list puts Featured first regardless of age. On the live site,
the four Featured picks in the reported view all predated the week.
A first-page filter would omit later additions.

We also compared the jobs described by [94 public listings](../integration/marketplace-coverage.md)
with the existing 447 agents and 40 teams. Some public listings described
the same result using different tools. Others combined tasks already
available separately. For example, several video workflows require
selecting a moment and timing captions. A script writer alone cannot
supply those outputs.

## Decision

Offer **What’s new** beside search on the website and in Squad. Both
clients read the existing cursor endpoint with the search term and both
listing kinds. Skip any number of older Featured picks. Stop at the first
page containing an expired ordinary entry, since ordinary entries follow
in descending creation order. Deduplicate by ID, show newest first and
derive every count and filter from this set. The oldest result schedules
the next expiry. The website preserves the selection in its URL.

Use the same 3D bird identity on the website from Featured through details.
A square team image shows up to four members. Smaller views load the
corresponding lower-resolution assets. The app keeps the person's own
style choice. Website [PR 121](https://github.com/autohandai/new-site/pull/121)
contains the presentation changes.

Compare by deliverable and review criteria. Keep the existing roles when
they cover the work. Combine related gaps into a specialist with an
intake question, a method, a check and a usable output. Assemble related
specialists into teams with one lead and a shared channel. A profile
cannot grant access to an external service. For example, a phone workflow
can prepare a script and record a supplied outcome without placing calls.

## Evidence

- The linked comparison maps 32 public workflows to earlier entries alone,
  seven to a mix and 55 to the new batch. The category pages supplied 89
  distinct links. The home and publisher pages supplied the remaining five.
- `bun run check:marketplace` validated 500 members, 667 skills and 55
  teams. The 53 new members are all available separately and represented
  in the 15 teams. Browser tests covered a mix of aged and recent listings,
  switching between agents and teams and all three pages of teams.
- The local SQLite rehearsal inserted four batches twice. The second run
  left all listing and current version records unchanged. Comparing live
  rows before and after showed the same 487 earlier IDs, status, versions,
  hashes and featured positions. Public previews matched all 68 additions.
- A production browser read all 184 unique results in the rolling week,
  including all 68 additions. The Teams URL survived reload. The narrower
  view found the new alt text writer by task. Those counts will change.

## Consequences

Opening the week can require multiple reads. It incurs no extra catalogue
reads on the home screen. A future change to the list ordering must also
change the stop condition, or move filtering to the service. The current
window uses the device clock. Expiry is automatic, while fresh additions
arrive on the next fetch. The comparison is a dated snapshot. It leaves
proprietary integrations, unattended scheduling and third-party actions
outside the profile import.
