# ADR-0292: Link a paired phone's onboarding answers to the signed-in account

Status: accepted, 2026-11-30. Contract 0.14 (0.13 is ADR-0291's runtime
lane). Companion records: site ADR-0003 (the endpoint and admin, in
dark-web-cli), squad-mobile ADR-0027 (the phone's hand-off and copy).

## Context

Squad for iPhone asks five optional onboarding questions and posts the
answers to autohand.ai with only an install id it makes (squad-mobile
ADR-0023). The owner wants to see in Admin › Squad › Onboarding whose answers
they are, and chose to link them through the computer the phone pairs with.

The phone has no Autohand credential: everything it does on the account goes
through this computer (marketplace, ADR-0256 and ADR-0290). This computer
holds the CLI credential (`auth.token` in the Autohand config) and exposes it
to route plug-ins only through `ctx.mobileRelayIdentity()`, which also checks
the owner context is current. autohand.ai cannot check a CLI credential
itself, so the site asks the API's `/v1/profile` with it (site ADR-0003),
the same check Squad's identity service makes.

## Decision

- **Phone → computer.** Capability `onboardingLink`, command
  `onboarding.link {installId}` → `{linked: true}` (contract 0.14). The
  install id is validated in the host (`[A-Za-z0-9-]{8,64}`, the site's
  format) before it goes anywhere. It is not receipted: linking twice is
  harmless, so there is nothing to deduplicate.
- **Computer → site.** The host calls the local route `POST
  /api/onboarding/link` (`server/routes/onboarding-link.route.mjs`), which
  posts `{installId}` to `https://autohand.ai/api/squad/onboarding/link`
  with `Authorization: Bearer <credential>`, `redirect: "error"` so the
  credential never follows a redirect, and a 10 s timeout
  (`server/onboarding-link.mjs`). `AUTOHAND_SITE_URL` may point it at a
  loopback site for checks, nothing else.
- **Remembered per account.** A link the site confirmed is kept in
  `<squad state>/onboarding-links.json` as install id → account id (no
  credential, at most 64 installs). The phone asks on every connect until it
  has an answer; once confirmed for this account, the computer answers from
  that file without calling the site. Another account signing in here makes
  the next ask call the site again, and the site moves the install to it.
- **Failures are "try again".** Signed out, a refused credential (site 401)
  or a disabled account answer 403 with a sentence to sign in; the site
  unreachable or failing answers 503; a second attempt for the same install
  within a minute answers 429 without calling the site. The route never
  answers 401 or 409, which the Squad window reads as the account changing
  (the same rule as the marketplace route).
- **No desktop UI.** The disclosure belongs where the answers are given, on
  the phone's question screens (squad-mobile ADR-0027). The desktop shows
  nothing; it is a courier for a decision the person already saw.

## Evidence

- `node scripts/check-onboarding-link.mjs` (fake site): no call when signed
  out or for a bad id; the call carries the credential and only the install
  id; the second ask is served from the file; another account calls again;
  a 500, a thrown fetch and a 401 each map to the right status; a retry
  within a minute does not reach the site; the route turns a 401 into 503.
- `node scripts/check-mobile-host.mjs` drives the real host over encrypted
  packets against the fixture bridge, with `AUTOHAND_SITE_URL` on the
  fixture's upstream: the snapshot offers `onboardingLink`; `onboarding.link`
  with `../../x` is refused; a valid id reaches the fake site once with a
  Bearer credential that never appears in the phone's reply, and a repeat is
  not sent again.
- `bun run check:mobile` and `bun run check:server` pass on the lane branch.

## Consequences

- The confirmation file can say "linked" after the site lost the row (a
  restored database, a manual unlink). The phone would then never re-link
  that install from this computer for this account. Accepted: a manual
  unlink is meant to stick, and a restore is rare; deleting
  `onboarding-links.json` makes the next connect link again.
- Linking happens only while the person is signed in here. A phone paired
  with a signed-out Squad keeps asking on each connect (cheaply: a 403
  without a network call) until someone signs in.
- One more outbound call to autohand.ai per phone per account, ever. No new
  long-lived state beyond the small JSON file.
- `scripts/lib/mobile-fixture.mjs` now also records the Authorization header
  of upstream calls and points `AUTOHAND_SITE_URL` at the same fake, which
  every mobile check inherits.
