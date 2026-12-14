# Squad API

Squad's independent control plane, intended for desktop sync and a future hosted
multi-tenant product. This is a separate Worker, database and pair of private R2
buckets, not a namespace hosted by the general Autohand API.

`cloudflare.config.ts` defines the service and its bindings. `/health` identifies
the service; private operations require a **Squad session**, not an Autohand
inference/API token. Autohand identity is verified at session exchange and
again for current-owner operations such as phone relay control and team access.

## Run and verify

Use Node 24.22+ and npm in this directory:

Install the repository's root dependencies first with `bun install --frozen-lockfile`.
The interoperability tests execute the real desktop backup client and broker;
an API-only dependency installation cannot resolve those runtime modules.

```sh
npm ci
npm run typecheck
npm test
npm run build
```

Tests run actual workerd HTTP routing, D1 transactions and R2 storage with a
fixture identity provider. They also run two temporary desktop stores through
the API. They do not upload a real user's memories.

For a local persistent API, use the same ID and persistence folder for the
migration and dev server:

```sh
export SQUAD_API_DATABASE_ID=00000000-0000-4000-8000-000000000001
node_modules/.bin/cf d1 migrations apply "$SQUAD_API_DATABASE_ID" --dir migrations --local --persist-to .cloudflare/local-state
node_modules/.bin/cf dev --local --persist-to .cloudflare/local-state --port 8787
```

Point a desktop bridge at `AUTOHAND_SQUAD_API_URL=http://127.0.0.1:8787`.

`cf dev` runs the Vite plugin, which does not take `--local` or
`--persist-to`, and `cf d1 query` has no local mode. For the marketplace, run
the Worker in workerd with persistent D1, both migration folders, the 200
seeds and the identity fixture (`identity-<name>` signs in; `alice` owns
"Kahu Studio"):

```sh
node scripts/local-marketplace.mjs --port 8797
```
Cloud sync remains off until Settings → Cloud sync → Enable sync. Opening the
section or discovering workspaces does not upload memories.

## Domain and authority

- A tenant is a cloud access group, shown as a team. Memberships belong to people
  and carry owner/admin/editor/viewer roles; these are distinct from agent members.
- A cloud workspace contains shared Squad data across devices. It is not a Git
  checkout path. Project/member memory references use portable IDs.
- A device registration is scoped to a user, tenant and workspace. It is not a
  credential for hosted code execution.
- Roles are checked on every private request. A tenant/workspace ID alone grants
  nothing. Owner removal is refused; ownership transfer is not implemented yet.
- Memory mutations require `baseRevision` and `Idempotency-Key`. A 409 means read
  the current entry before choosing a resolution. Deletions are versioned
  tombstones (`content: null`), not missing objects. Scope cannot change in place.

All private responses are `Cache-Control: no-store`. Success uses
`{success:true,data:...}`; errors use `{success:false,error:{code,message},requestId}`.
The public release manifest is a flat, versioned JSON document, with ETags.

## HTTP contracts

| Method | Path | Authority / result |
|---|---|---|
| POST | `/v1/auth/exchange` | `{identityToken,deviceName}` → 24-hour Squad session |
| GET / DELETE | `/v1/auth/sessions`, `/v1/auth/sessions/:id` | List / revoke own sessions |
| DELETE | `/v1/auth/session` | Revoke current session |
| GET | `/v1/me` | Current Squad identity |
| GET | `/v1/owners` | Personal owner and, with `X-Autohand-Identity`, currently accessible Autohand team owners |
| GET / POST | `/v1/tenants` | List memberships / create a team as owner |
| PATCH | `/v1/tenants/:tenant` | Administrator renames a team |
| GET | `/v1/tenants/:tenant/members` | Human memberships |
| PATCH / DELETE | `/v1/tenants/:tenant/members/:user` | Manage non-owner membership; only owner grants/manages admins |
| POST / DELETE | `/v1/tenants/:tenant/invitations`, `.../invitations/:id` | Create / revoke email-bound invitation; no email is sent |
| POST | `/v1/invitations/accept` | Accept capability with matching signed-in email |
| GET / POST | `/v1/tenants/:tenant/workspaces` | List / administrator creates workspace |
| DELETE | `/v1/tenants/:tenant/workspaces/:workspace` | Administrator archives workspace, preserving data |
| GET / POST | `/v1/tenants/:tenant/workspaces/:workspace/devices` | List / register own device |
| GET / PUT | `/v1/tenants/:tenant/workspaces/:workspace/memory/:id` | Read / editor CAS mutation |
| GET | `/v1/tenants/:tenant/workspaces/:workspace/memory/changes?cursor=0&limit=100` | Ordered immutable changes, including deletions |
| GET | `/v1/tenants/:tenant/audit` | Administrator reads latest content-free events |
| GET / PUT | `/v1/releases/:channel/manifest` | Public discovery / separate publisher credential |

## Encrypted phone relay

Computers explicitly enable **Reach from anywhere** and connect outbound to
the `MobileRelay` SQLite Durable Object export. Every control route below
requires a Squad session and `X-Autohand-Identity` for the same actor. Team
write access is freshly checked. Room IDs bind actor, owner, dataset and
computer; knowing an ID is not authority.

| Method | Path | Body / result |
| --- | --- | --- |
| POST | `/v1/mobile-relays` | `{computerID,actorID,ownerScope,teamID?}` → `{roomID}`; ownerScope is the desktop's opaque dataset scope SHA-256 |
| GET + WebSocket upgrade | `/v1/mobile-relays/:roomID/host` | One outbound computer socket; `relay.ready` confirms protocol, computerID and leaseUntil |
| POST | `/v1/mobile-relays/:roomID/lease` | Renew the ten-minute host lease after current access verification |
| POST | `/v1/mobile-relays/:roomID/offers` | `{pairingID,expiresAt}` → `{endpoint,relayToken}`; ten-minute bootstrap route |
| POST | `/v1/mobile-relays/:roomID/offers/:pairingID/approve` | `{deviceID}` promotes that route after local matching-code approval |
| POST | `/v1/mobile-relays/:roomID/devices/sync` | `{deviceIDs}` removes cloud capabilities no longer in the local private key store |
| DELETE | `/v1/mobile-relays/:roomID/devices/:deviceID` | Remove one phone's routing capability |
| POST | `/mobile/:roomID/v1/mobile` | Native phone `{relayToken,packet}` → original encrypted packet; no account credential |

The public route rejects browser Origins, unknown routes, invalid/expired
capabilities and unapproved device IDs. Raw capabilities stay in QR/device
storage and POST bodies; only SHA-256 hashes persist at the relay. Socket
frames contain ciphertext and routing IDs, not Autohand credentials or keys.
The relay has no durable message queue: at most sixteen pending requests,
twenty approved phones and 25 seconds per response. Reconnect does not replay
work. The computer's durable receipt and canonical queue own deduplication.
For a manual control-plane migration from this directory, use
`npx wrangler d1 migrations apply squad-control-plane --remote -c wrangler.migrations.json`.
Confirm the account and target before applying remote migrations.

Apply migration `0003_mobile_relays.sql` before deploying the SQLite export.
See [phone protocol and verification](../../docs/integration/mobile-companion.md)
and [ADR-0212](../../docs/adrs/ADR-0212-outbound-encrypted-phone-relay.md).

## Owned agents and portable backups

Personal agents live under `/v1/users/me`; Autohand team agents live under
`/v1/teams/:accountId`. Both require a Squad session. Team requests also require
`X-Autohand-Identity`, matching the session's immutable identity, so current
Autohand account membership and write permissions can be rechecked. These
owners are separate from the cloud-sync tenants above.

Each owner exposes agent and shared-state retrieval, revision-checked writes,
managed-file uploads/downloads, JSON/YAML export, and retained immutable backup
plans. The public format is versioned as `autohand-squad` v1 and published at
`/schemas/squad-backup-v1.json`. See the complete
[owned API and backup contracts](../../docs/integration/backups.md#hosted-api)
for routes, limits, authentication, pagination and retry behavior. Retrieval
does not implicitly publish a desktop's local data; cloud uploads are explicit.

Create a memory:

```json
{
  "baseRevision": 0,
  "content": {"text":"Keep provider proof with the change.","scope":"team","memberId":null,"projectId":null}
}
```

Use a new idempotency key for each logical edit and repeat the same key/body on
retry. A deletion uses the current base revision and `content: null`. Text is
limited to 500 characters; initial workspace capacity includes 2,000 entries
and tombstones. Changes are paged with the returned cursor and `hasMore`.

## Agent marketplace

Public agent templates live in a second database, `squad-db`, bound
as `MARKETPLACE` ([ADR-0246](../../docs/adrs/ADR-0246-agent-marketplace.md),
[contract](../../docs/integration/marketplace.md)). Browsing, detail and
template download need no account; publishing needs a Squad session (teams:
owner or admin with full write access); moderation needs
`MARKETPLACE_ADMIN_TOKEN` (≥ 32 characters), held only by the website's admin
functions. Apply the missing files in `marketplace-migrations/` in order.
Check for `listings.connectors` and `search_queries` before applying 0003.
A working category count alone does not prove browsing works. Verify
`/v1/marketplace/home?per=6`, team search and a listing detail after migration.

Agents live in `marketplace-seeds/agents.json` and its companion seed files.
`crew.json` holds the specialists from the former built-in teams. Their
listings in `teams.json` refer to these agents by slug. Use `--crew-only`
on a seeded database to add just those listings without updating curation.
`presets.json` holds the nine standalone members for roles missing from
the original catalogue. Use `--presets-only` for those members. Write
each batch to a fresh directory to keep earlier batch files separate.

The 67 roles in `engineering-profiles.json` supply a question, method,
proof and common pitfall to `scripts/engineering-seeds.mjs`. The 13 teams
use those agents by slug. The `--engineering-only` batch keeps each
listing together with its first version and preserves featured order.
The 53 members in `specialist-profiles.json` and their 15 teams use
`--specialists-only`. This selector includes only the new standalone members
and teams they lead. Every member of these teams belongs to this batch.
Each profile supplies the procedure, result and review criteria used in
its skill and member instructions. Changes to a published profile also
affect the hashes of every team that includes it. See the
[workflow comparison](../../docs/integration/marketplace-coverage.md).

Run `node scripts/check-marketplace-seeds.mjs` to validate uniqueness,
role coverage, team composition and skills before generating batches.

```sh
node scripts/marketplace-seed.mjs --check                 # validate every seed
node scripts/marketplace-seed.mjs --batches <folder>      # cf d1 query --batch files
node scripts/marketplace-seed.mjs --crew-only --batches <folder>
node scripts/marketplace-seed.mjs --presets-only --batches <folder>
node scripts/marketplace-seed.mjs --engineering-only --batches <folder>
node scripts/marketplace-seed.mjs --specialists-only --batches <folder>
```

## Agent email

Members of accounts on `MAIL_ACCOUNT_DOMAINS` (`autohand.ai`) can hold an
address on `MAIL_DOMAIN` (`code.autohandai.com`)
([ADR-0262](../../docs/adrs/ADR-0262-agent-email-addresses.md)). The
`autohandai.com` zone's Email Routing catch-all sends to this worker; literal
rules for other teams' addresses win over it, and each of those names must be
listed in `MAIL_RESERVED` so Squad never hands it out. Migration
`0004_agent_mailboxes.sql` holds addresses and waiting mail.

The marketplace binding and `MARKETPLACE_ADMIN_TOKEN` are only required when
`SQUAD_DATABASE_ID` is set; without it, every marketplace route
answers 404.

## Deployment and release publication

The target account must own `autohand.ai`. Create **new Squad-owned resources**:
`squad-control-plane` and `squad-db` (D1), `squad-memory` and
`squad-releases` (private R2). Set `SQUAD_API_DATABASE_ID` and
`SQUAD_DATABASE_ID` to the databases' real IDs, apply
`migrations/` and `marketplace-migrations/` to each, then deploy. Never point the binding at the general API database.

Keep `global_fetch_strictly_public` enabled: identity and current team checks
call a public Cloudflare Worker. Local outbound-service fixtures cannot verify
that deployed routing. [ADR-0199](../../docs/adrs/ADR-0199-public-worker-identity-routing.md)
records the isolated hosted failure and flag-only comparison.

`RELEASE_PUBLISHER_TOKEN` is a Worker secret of at least 32 characters. The
matching CI secret is `SQUAD_RELEASE_PUBLISHER_TOKEN`. Configure it without
putting values in source, command arguments or logs.

`.github/workflows/squad-api.yml` verifies the independent package. Deployment
is explicit or enabled with `SQUAD_API_DEPLOY_ENABLED=true`; it needs the account,
database ID and deployment credential. `.github/workflows/release.yml` publishes
stable release metadata in a separate retryable job when
`SQUAD_API_RELEASES_ENABLED=true`. Installer hashes and all four desktop targets
are verified by `scripts/publish-squad-api-release.mjs` before that job writes
the channel pointer. `SQUAD_API_URL` defaults to `https://squad.autohand.ai`.

Desktop checks prefer this service. `AUTOHAND_SQUAD_UPDATE_SOURCE=api` requires
it; `github` explicitly selects legacy discovery. The default `auto` tolerates
temporary API unavailability during rollout, while malformed metadata and
permission failures fail closed. Nightly requires its own valid API metadata.
Existing general-account/inference settings are not repurposed as cloud sessions.

Automatic cloud sync currently covers shared team memories. Owned agent and
conversation backups are explicit snapshots, not continuous profile or message
sync. Hosted execution, account purge, billing, orphan-blob collection and
automatic retention policies remain future work. See
[ADR-0151](../../docs/adrs/ADR-0151-dedicated-multitenant-squad-api.md) and
[ADR-0152](../../docs/adrs/ADR-0152-explicit-cloud-memory-sync.md).
