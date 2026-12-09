# ADR-0332: Members on the Autohand account page

Date: 2026-12-09
Status: Accepted (workerd tests; the API, the website and a Squad release are not yet deployed)

## Context

The person asked for the members in their Squad, from the marketplace or made
by them, to show on their autohand.ai profile, on the platform page and in the
account menu, so they can see and manage them there. ADR-0280 already keeps
each member's profile in the Autohand account, so the data exists. Three things
stood in the way:

- The Squad API answered only its own `ss_` session. The website's first
  version (autohand.ai commit 1334f348) traded the person's Autohand session
  for one at `POST /v1/auth/exchange` and kept it in a cookie. That works, but
  the exchange is limited to 30 attempts a minute per `cf-connecting-ip`
  bucket, and calls from the website's server may all land in one bucket. It
  also left a Squad session token in a browser cookie.
- Team-owned members need `X-Autohand-Identity` and one read per team.
- Which marketplace listing a member came from lives only on the computer
  (`marketplace-imports.json`, ADR-0246 and ADR-0253). Nothing told the account.

## Decision

1. `GET /v1/account/members` and `DELETE /v1/account/members/:id[?team=]`
   take the person's Autohand credential in `X-Autohand-Identity` and make no
   Squad session. The credential is checked against api.autohand.ai exactly as
   the exchange checks it, so these routes grant nothing a holder of that
   credential could not already get from the exchange. Any request with an
   `Origin` header is refused: only a server holding the credential can ask.
   The website calls it over a Cloudflare service binding.
2. The list resolves the person's owners once (personal, then teams from
   `/v1/accounts`) and returns every live member grouped by owner, in one
   query. It returns a summary only: name, role, description, bird, skill
   count, update time and source. Instructions, personality and voice stay out.
3. Removal is the existing revision-checked tombstone (`PUT .../profiles/:id`
   with `content: null`, ADR-0280), run through the same code with the same
   team write rule. Copies already on a computer stay there.
4. A profile may carry an optional `source: { listingId, version, kind }`. The
   computer that added the member sends it, from its import record, a team
   import naming every member it added. It travels one way: it is never merged
   field by field and never raises a conflict, and a member created on another
   computer from the account does not take it into its local profile.

## Consequences

- The website no longer needs the exchange, its cookie or its rate limit for
  this; every list costs one or two calls to api.autohand.ai (`/v1/profile`,
  and `/v1/accounts` for teams), the same as one exchange.
- The source appears only after the computer that added a member runs a Squad
  release with this change and syncs once. Members added before import records
  existed, or on a computer that never syncs, show no source. A computer on an
  older Squad that edits a member sends its profile without `source`, so the
  account forgets it until the adding computer syncs again.
- The list reads at most 50 owners (D1 binds at most 100 parameters); a person
  on more than 49 teams sees the first 49.
- These routes have no rate limit of their own. A credential holder could call
  api.autohand.ai directly at the same cost, so we did not add one.
