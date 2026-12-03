# ADR-0324: Phone notifications go through the relay, sealed for the phone

Status: accepted, 4 December 2026. Phone side: squad-mobile ADR-0042. Host
contract 0.18. Implemented, not deployed: the Squad API needs an APNs key, a
deploy and the D1 migration `0008_mobile_push_tokens.sql`, all left to the owner.

## Intent

What the person wants: when a member asks permission (run a command, write a
file), their iPhone shows it, on the lock screen too, with Allow and Deny,
and tapping one answers the member without opening Squad. Also a
notification when a member is waiting on them (`squad_ask`) and when a reply
they sent from the phone finishes while the phone is in a pocket.

Done, from their side: the notification names the member and the command;
Allow runs the command once on the Mac; nothing about the request is
readable by Autohand's servers or Apple; a phone open on screen is not also
buzzed.

This lane also lays the push path later lanes reuse (Live Activities, Watch,
scheduled-job results), so the pieces are general: a token per paired phone,
one authenticated "push to this phone" route, and a sealed body.

## Context (what was there)

- Nothing sent APNs. The phone learned of a permission question only by
  asking: `inbox` and the cards in `conversation` (ADR-0252, ADR-0263), every
  8 s while open, never while closed.
- The engine waits one hour for a permission decision (ADR-0161); a question
  left unanswered is denied when the turn ends. A person away from the phone
  app lost those turns.
- The Mac reaches phones directly or through the relay in `services/squad-api`
  (ADR-0228). The relay already authenticates the computer (account session +
  current identity), scopes a route to actor/owner/computer, and knows which
  device ids the computer approved (capabilities in the `MobileRelay` Durable
  Object).
- A token-based APNs sender from a Worker exists in another Autohand service
  (`api/src/services/mobilePush.ts`); read, not copied wholesale: it has an
  outbox queue and token encryption that this path does not need yet.

## Decision

1. **Events on the bridge.** `server.mjs` emits `permission.pending` when a
   permission card is created for a live turn and `question.pending` when a
   member asks the person (`PersonQuestions` takes an `asked` hook). Reply
   completion uses the existing `chat.finished` / `run.finished`.
2. **The notifier (`server/mobile/push.mjs`)** listens to those events and
   pushes to each paired phone that has a token and has **not reached this
   computer in the last 12 s** (the phone polls every 8 s while on screen).
   One push per request id. Replies only for a member the phone itself
   messaged (`awaitReply` from the `message` command), sent on `chat.finished`
   (it carries the preview) or 1.5 s after `run.finished`.
   Scheduled-job results (ADR-0326's `onScheduledJobFinished` hook) go to
   every away phone as a reply notification, "Mara · Morning check", with
   "Ran N min late · " before the preview when late. The controller imports
   the hook dynamically: until that lane is merged, job pushes are off.
3. **The phone registers its token** with a new receipt-free command
   `push.register {token, environment}` (or `{token: null}` when notifications
   are off). The computer keeps it on the device record and PUTs it to the
   relay; on every relay reconnect all tokens are re-registered.
4. **Sealed body.** Everything the person reads (member name, "Asks to run a
   command", the command, the reply preview) is AES-256-GCM sealed with a
   notification key = HKDF-SHA256(device key, info
   `autohand-squad.mobile/1/push`), AAD `autohand-squad.push/1/<computerID>/<pushID>`.
   The phone derives the same key; its service extension opens it.
5. **The Squad API composes what Apple shows.** `POST
   /v1/mobile-relays/:room/devices/:device/push {kind, pushID, cardID?,
   thread, sealed}` (strict schema). The Worker writes the visible alert from a
   fixed table: "Squad · A member is asking for permission." (time-sensitive,
   category `SQUAD_PERMISSION`, expires in 1 h), "…is waiting for your
   answer." (`SQUAD_QUESTION`), "A member replied." (`SQUAD_REPLY`, 24 h).
   A computer cannot choose visible words, so a stolen computer session cannot
   send phishing text to the lock screen. `thread` is a hash of computer and
   member, not a name.
6. **Tokens in D1** (`mobile_push_tokens`, per route and device), only for a
   device the Durable Object says this computer paired; removed on revoke, on
   device sync, and when Apple answers 410 or 400 BadDeviceToken /
   DeviceTokenNotForTopic (the computer then forgets it too and the phone
   registers again on its next launch). Stored plain: a token cannot send
   anything without the APNs key.
7. **Rate limit in the Durable Object**: 10 a minute and 120 an hour per
   phone. A demo build once raised 17 permission cards in one reply
   (ADR-0161), so the minute limit is above one reply's burst.
8. **APNs from the Worker**: ES256 provider token (team J59GX2DRN2, key id
   and .p8 as secrets), reused 40 minutes per isolate, re-minted once on 403
   ExpiredProviderToken; sandbox vs production host per token. Without the
   key every push answers 503 `push_unavailable` and the computer stops asking
   for an hour. The key bindings exist only with `SQUAD_APNS=1` at deploy, so
   a deploy before the key exists still works.

### Privacy: why sealed rather than "Mara needs you"

A minimal clear-text "Mara needs you" was the cheaper option. It was turned
down because the person would then approve a command from the lock screen
without seeing it, which defeats the point of asking. Clear text with the
command was turned down because commands carry secrets (`curl -H
"Authorization: Bearer …"`) and would pass through Cloudflare and Apple
logs. Sealing costs one service extension on the phone (ADR-0042). Apple and
the Squad API see: that a permission/question/reply push happened, a random
computer id, a random card id, a per-member hash and ciphertext.

## Evidence (what was run)

- `services/squad-api`: `npx tsx --test test/push.test.ts`, 5 tests pass. The
  provider token verifies against the key's public half (ieee-p1363); a fake
  APNs on Apple's hostnames (Miniflare outbound service) gets the push from
  the deployed-shape Worker; 11th push in a minute → 429; a 410 token is
  deleted and the next push answers `push_not_registered`; revoke deletes the
  token; another account gets 404; extra fields (`title`) → 400. The last test
  drives the **real** `createMobileService` + `createMobileRelay` +
  `createPushNotifier`: phone registers over the relay, a permission while
  the phone was just seen sends nothing, a minute later one push reaches fake
  APNs, the captured body contains none of `Mara`, `npm test`, the flag or the
  tool name, and the phone-side HKDF key opens it to the expected content. A
  repeated event sends nothing more.
- Full API suite `npm test`: 63 tests, 61 pass, 2 skipped (env-gated), 0 fail.
  `npm run typecheck` passes.
- `bun run check:mobile` passes, including the new `check-mobile-push.mjs`
  (sealing vector shared with the Swift tests, presence, dedupe, reply only
  when asked, 410 forgets, 503 pauses).
- Phone side and simulator proof: squad-mobile ADR-0042.

## Consequences

- **Relay required.** A phone paired on Wi-Fi only, or a computer with
  "Reach from anywhere" off, gets no notifications: pushes need the account
  route. `push.register` answers `delivery: "unavailable"` then.
- **Not deployed and not proven against Apple.** Nobody has sent to real APNs
  from this Worker. The HTTP/2 requirement of APNs is assumed to be met by
  Workers' `fetch`, as the other Autohand service relies on. The owner must
  create the key, set secrets, apply the migration and deploy.
- **No delivery queue.** A push that fails (Apple 5xx, relay down) is not
  retried; the card stays in the phone's Inbox. The reference service's
  outbox/retry was left out.
- **Only the phone that messaged gets the reply notification**; replies to
  desktop-started turns notify nobody, by design.
- **12 s presence heuristic** can miss a phone that left the app in the
  previous few seconds; such a question waits in the Inbox.
- Questions (`squad_ask`) notify but can't be answered from the notification;
  a tap opens the chat.
- A custom relay (ADR-0282) without APNs secrets pauses pushes for an hour
  after each 503.

## What was learnt

- The first wiring deadlocked on paper: `push.register` runs inside the
  service's serial chain, and the first `savePushToken` queued itself on the
  same chain. Writing the token directly inside `handle` fixed it.
- The first version of the migration split on `;` inside a SQL comment and
  failed in Miniflare ("SQL code did not contain a statement"); migration
  comments here must not contain semicolons.
