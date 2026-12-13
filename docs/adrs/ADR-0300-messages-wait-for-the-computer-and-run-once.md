# ADR-0300: Messages wait for the computer, and run once

Status: accepted, 2026-12-01. The relay mailbox is built on the lane and
tested locally only; deploying it needs the owner's separate approval. Amends ADR-0111 (restart pause) and ADR-0294 (a crash between
accepted and answered). The phone half is squad-mobile ADR-0031; host contract
0.16.

## Context

The owner, 1 Dec 2026: "We lost the ability to communicate with our agents
remotely and keep trying to connect but if i turn off my computer it should be
able to load the last chat log and being able to queue the messages i sent so
when i'm back online it executes that in the computer i guess we need to
implement that in the desktop too."

What was found on the owner's Mac and phone, read only:

- **The Mac was asleep.** `pmset -g log`: lid closed on battery 30 Nov
  15:40:34, next full wake 1 Dec 09:38:55. In those 1,078 minutes it was
  awake about 19, in 156 dark wakes. The phone's app last saved its scene at
  18:39 on 30 Nov, when the Mac was fully asleep (18:30:58 to 18:42:31). The
  host last heard that phone at 10:15 that morning. After the wake the
  installed 0.1.26 host reported both routes connected, with a relay
  heartbeat of 10 to 15 ms. The relay forwards to a live socket and stores
  nothing, so nothing could have answered.
- **Not explained: with the Mac awake the phone still did not connect** (the
  owner, 1 Dec). The host was healthy at 10:27: ownership ready, both routes
  connected, a bogus packet refused in milliseconds, so its queue was not
  stuck. It had decrypted nothing from the phone on any route since 30 Nov
  10:15. The firewall log from 30 Nov 12:20 shows four inbound flows to
  Squad's node, all from this investigation's own requests, all allowed. So
  the phone's requests were not arriving, on either route, for a reason not
  found. "It was asleep" explains the failures of that night, not this one.
- **A paused member takes messages and runs none.** One member's queue had
  been paused on that Mac since 25 Nov, after a follow-up failed. A phone
  message accepted on 26 Nov never started. The phone had no way to show why.
- **Every restart paused waiting work.** `QueueStore.load()` paused each
  member that had any queued follow-up, so a message accepted just before a
  restart waited for someone at the desktop.
- **A crash between accepted and answered** made a `message` an unknown
  outcome, although the queue already dedupes it on the request id.
- **On the desktop**, with the local service down, a message became a failed
  reply ("could not answer: Squad's local service did not answer…") with a
  Retry. Nothing queued it.

A first suspicion was wrong and is kept here: the broker restarts the worker
(which holds the phone routes) when the 24 h credential check expires and
starts it again on the next request, so a computer with no window open might
stay unreachable. The menu bar shell polls every 5 s (`TRAY_REFRESH`), and the
30 Nov restart took 7 s, so it is unlikely to matter.

## Decision

1. **A safe command interrupted by a restart runs again.** For the commands
   that find their own first attempt (`SAFE_TO_RERUN`, which includes
   `message`), an accepted receipt with no answer is run again when the phone
   asks with the same request id. Any other command still answers
   `outcome: "unknown"` and is never repeated by itself (ADR-0294).
2. **Messages the person typed that never started run after a restart**, from
   the phone or the desktop (`typedBy: "person"`, kept on the item as
   `typedByPerson`, and kept through an edit). Anything
   else keeps the old pause: a turn interrupted half-way (what waits behind it
   may depend on it), and any member with work waiting that the person did not
   type (an automation, another member, an assigned task), even if their own
   message waits with it. One that waited more than 24 hours asks too. A pause
   already there, by the person or a failure, stays with its reason. Items
   saved before this change have no mark, so they wait as before.
3. **The phone is told about a paused queue** (contract 0.16): `conversation`
   carries `queue: {paused, reason, waiting}` while a member is paused, and
   `queue.resume` lets it run, checked against write access.
4. **The desktop composer holds a plain message while the local service is
   away.** It waits in the window's owner-scoped storage, shows in the same
   follow-up list ("Waiting for Squad · 5 min ago", editable, removable), and
   when the service answers it is posted to the member's queue with its own id
   as `clientRequestId`. It is a front for the queue, not a second one
   (`src/lib/held-messages.js`). A goal, a handoff and a retry keep today's
   error with Retry: they depend on what is live now.
5. **Old words ask.** A held message older than 24 hours, and a queued one
   that waited that long across a restart, waits for the person. 24 hours is
   a judgement: long enough for a night with the lid closed, short enough
   that "deploy it now" from last week never runs by itself.

6. **The relay is listed from the saved grant** while this computer is set to
   use it but has not reconnected since starting. Phones take the list as the
   whole truth (older phones still do), so leaving it out cost a phone its only
   route from elsewhere. It is marked `connected: false`. Found in the code; not
   shown on the owner's phone.

### Keeping the Mac reachable, or keeping the message

A Mac that is on can be kept awake with a power assertion, and Squad could hold
one while a phone is paired. It helps on power with the lid open, or closed
with a display. It does not help the case that happened: lid closed on
battery sleeps regardless. Power Nap and network wake give seconds at a time (19
minutes in 18 hours that night), too little to run a member, and a wake can't
start from the phone. Holding the Mac awake on battery would also drain it. So
a lid-closed Mac on battery can't run members at all, and the honest thing is
to keep the message and run it when the Mac is back. No assertion was added.
For work to continue with the laptop shut, the members have to live on a
computer that stays on.

### A mailbox on the relay (built on the lane; not deployed)

Approved by the owner on 1 Dec 2026 to build and test locally. Deploying it is
a separate decision (steps below).

- **Shape.** A phone whose computer is away leaves a sealed copy of each
  waiting message: `POST /mobile/<room>/v1/mailbox` `{relayToken, packet}` →
  202. Also `POST …/v1/mailbox/status` (how many wait) and
  `DELETE …/v1/mailbox/<requestID>` (taken back when the person removes it).
  The room's Durable Object keeps it in a `mail` table and pushes every waiting
  message, oldest first, to a connected computer that said it reads mail
  (`x-squad-mailbox: 1` on `/host`). The computer runs each through
  `service.packet(…, 'mailbox')` and acknowledges; the relay deletes on
  acknowledgement. Only a device grant can leave mail, only for its own device
  id and this room's computer.
- **Only messages, only for a day.** The sealed body says `deferred: true`.
  The computer accepts a mailbox packet up to 24 h old only when it says so and
  is `message` or `group.message`; anything else still has the two-minute clock
  check. 24 h is the same line after which the phone asks before sending, so
  nothing old runs unasked. The relay drops mail after 24 h (on each access and
  by alarm).
- **Exactly once** comes from the computer's receipts, not the relay. The phone
  still sends each message directly when the computer answers, with the same
  request id, and gets the receipt's answer. A replay within the day hits the
  receipt (kept 30 days); a later one is refused as too old.
- **Limits.** 64 KB per message (413), 100 waiting per device and 2 MB per room
  (429 `mailbox_full`), 120 per device per minute (429 `mailbox_busy`, kept in
  memory, reset if the object is evicted). Over a limit the phone keeps the
  message, as without a mailbox.
- **Order.** The phone leaves a chat's messages in order and stops at the first
  that fails or must wait (over a day old, another pairing, an unknown
  outcome), so the relay never holds a later one without the earlier.
- **Unpair.** Revoking a device, and the computer's device sync, delete that
  device's mail with its grant.
- **Kill switch.** `SQUAD_MAILBOX=off` makes the mailbox answer 404, exactly as
  a relay without one, and each room deletes what it holds when its computer
  next connects or its alarm fires.

**Old and new together**

| | Behaviour |
|---|---|
| New phone, old relay | 404: the message stays on the phone, as before |
| New phone, old computer | the computer doesn't list `mailbox`, so the phone leaves nothing |
| Old phone | never leaves mail |
| Old computer, new relay | no `x-squad-mailbox` header, so it is never sent mail |
| New computer, old relay | the header is ignored; nothing changes |

**What the relay learns.** It cannot read messages, their member or group, or
the command (all sealed). It does learn, per room and device: that a message
was left and when; how long it is (ciphertext length is the plaintext length
plus a fixed overhead, in base64); its request id (random); when the computer
took it (so when the Mac woke); and how many wait. It holds ciphertext at rest
for up to a day, where before it held none. Durable Object storage keeps point-
in-time recovery (30 days, as documented by Cloudflare; not checked for this
account), so "deleted" mail can be recovered by whoever controls the account
for that long. Device keys are long-lived and there is no forward secrecy: a
device key taken later opens anything kept. That is the main cost.

**What a stolen grant allows.** The same as today (send packets the computer
rejects without the device key), plus: leave junk the computer rejects and
drops; fill that device's 100 slots or the room's 2 MB, so the real phone's
mail is refused and stays on the phone; read how many wait; and take back mail
whose random request id it knows. It cannot read, forge, or make anything run
twice. Revoking the phone ends it. Whoever runs the relay can also delay mail
up to a day, drop it, or deliver it out of order; the computer does not check
order across messages.

**Cost, estimated, not measured.** Per message: one Worker request and one
Durable Object request to leave it, an acknowledgement over the open WebSocket,
and about three SQLite row writes. At Cloudflare's list prices as I knew them
(Workers $0.30 per million requests, Durable Objects $0.15 per million
requests, SQLite $1.00 per million rows written, $0.20 per GB-month; check
before relying on them), 1,000 people leaving 20 messages a day is about 0.6
million requests and 1.8 million rows a month: roughly $2 to $3, likely within
the plan's included amounts. Storage is bounded at 2 MB per computer.

**Production steps (for the owner's OK; nothing below was run).**
1. Merge `lane/remote-offline` of both repositories (the relay must be live
   before a phone build that leaves mail is shipped, though either order is safe).
2. In `services/squad-api`, note the live version so it can be restored:
   `node_modules/.bin/wrangler deployments list --name squad-api`.
3. Deploy as usual from the Mac (memory: squad-api-deploy):
   `SQUAD_API_DATABASE_ID=… SQUAD_MARKETPLACE_DATABASE_ID=… SQUAD_EMAIL_SENDING=1 node_modules/.bin/cf deploy --tag <sha> --message "Relay mailbox (ADR-0300)"`.
   There is no D1 migration: the `mail` table lives in each room's own storage
   and is created on first use.
4. Check: `GET /health` is 200; `POST /mobile/<64 zeros>/v1/mailbox` with a JSON
   body answers 403 `relay_unavailable` (before the deploy it answers 401: the
   route didn't exist); `/v1/marketplace/categories` and
   `/v1/releases/stable/manifest` still answer.
5. Ship Squad desktop (the computer side), then Squad for iPhone.

**Rollback.**
1. Switch it off first: redeploy the same code with `SQUAD_MAILBOX=off`. Phones
   see a relay without a mailbox and keep their messages. Rooms delete what they
   hold when their computer next connects, or within a day by alarm.
2. Only after a day, if the code itself must go: `node_modules/.bin/wrangler
   rollback <version from step 2> --name squad-api`. Rolling back without step 1
   leaves any mail rows unread in storage indefinitely: the old code neither
   reads nor deletes them.
3. The desktop and phone need no rollback for this: each works with a relay
   without a mailbox.

## Consequences

- A typed message now runs on its own after a restart. That is the point, and
  it is a real change for someone who relied on the old pause as a chance to
  look. Pause, per member, still holds it.
- `typedBy` is what the composer and the phone say, not proof: anything that
  can already post to the local queue API could set it.
- The item's mark is named `typedByPerson`, not `typed`: Dreaming (ADR-0293)
  keeps the words the owner typed in `typed` and clears it on an edit, and the
  two meanings collided under one name. Found by lane-dreaming before either
  lane landed; check-queue-lifecycle covers the edit.
- An interrupted turn still waits for a person. Away from the computer, the
  phone can now resume it, but what the interrupted turn half-did isn't shown.
- Exactly once for a phone `message` leans on the queue keeping the item.
  Finished items are pruned past 200 per member (ADR-0295), so a retry of a
  message that old in a very busy chat could run again within the 30 days.
  Not changed.
- An edit of a held message whose answer was lost meets "This receipt belongs
  to a different message" and waits with that text: it never runs twice, and
  the person removes it.
- Held messages are plain text in the window's storage on this computer, as
  chat history already is, and are lost with that storage. If the storage
  refuses the write the composer gets the text back. A window closed while
  away sends them when it next opens.
- The direct send now asks `/api/health` first. A service that dies after
  that and during the send is ambiguous, so that still shows Retry.
- Attachments: files must already have been uploaded; with the service away
  nothing new can be attached. The phone sends text only.
- Two windows can both post the same held message; the queue keeps one.

## Evidence

Each shown failing first, then passing (exit codes read):

| Check | Failed first at |
|---|---|
| `check-mobile-receipts.mjs` | "a message accepted before a restart runs when the phone asks again: Delivery was interrupted…" |
| `check-queue-lifecycle.mjs` | "a follow-up that never started does not pause its member after a restart"; later, for work the person didn't type, "lia: work the person did not type still waits for them after a restart" |
| `check-mobile-host.mjs` | the `queues` capability (`false == true`) |
| `check-held-messages.mjs` | the module did not exist, so its assertions were not each shown failing |
| `check-held-messages-browser.mjs` | "the message waits in the list timed out", with the hold disabled |
| `services/squad-api/test/mobile-relay.test.ts`, mailbox tests | "a pairing capability can't leave mail" (401: no route), and the limits test (0 accepted) |
| `check-mobile-offline.mjs <squad-mobile>` | with the old `service.mjs`: "the same message is answered from its first attempt"; with the old `store.mjs`: "each ran once, in order, after the restart" |

The last one runs the phone's real Swift outbox and client against the real
encrypted host, `QueueStore` and dispatcher, with a fixture turn: three
messages written with the computer off survive the app being killed, the
computer dying before it answers, and dying again before it runs them. It
needs the squad-mobile checkout, so it is not in `check:mobile`.

The relay path end to end (`services/squad-api/test/mobile-relay.test.ts`: the
repository's relay in Miniflare, the real host, and the phone's Swift client
with `SQUAD_MOBILE_PROJECT`) passes 16 of 16 on this branch (one native-iPhone test skipped), inside the
network sandbox with a prebuilt Swift probe (`SQUAD_MOBILE_PROBE`), including
the mailbox:
  - messages left while the computer is away run once, in order, when it
    connects; a repeat is kept once; the caps hold; a message can be taken back;
  - an older computer is never sent mail; a stale or unmarked packet does not
    run; a revoked phone's mail never runs;
  - the alarm deletes expired mail with no request (`SQUAD_MAILBOX_TTL_MS`,
    clamped to between 1 s and 24 h, makes it 1.5 s in the test);
  - the 121st attempt in a minute is refused even with room to spare;
  - switched off, the mailbox answers 404 and a room deletes what it held when
    its computer connects;
  - the Swift client's own sealed mail ran once, and its direct retry was
    answered from the same receipt.
Each of the alarm, rate and purge rules was broken in turn and its test went
red. `tsc --noEmit` passes with generated Worker types (`cf workers types`),
on this branch and on `lane/sm-fixes`.

**The flaky "a new QR names every route" was a race on the base too.**
Approval started the phone's standing grant in the background
(`afterApprove: void relay.grant()`), and the phone's first snapshot could
arrive before it was saved, carrying a relay route without a token. A test
that holds grant writes for 500 ms behind a proxy fails on `lane/sm-fixes` and
on this branch before the fix, every time. Base runs without the delay passed
15 of 15, which is why it looked like this change. Fix: the controller's
`approve` now waits up to 5 s for the grant after `service.approve`. It can't
wait inside `service.approve`: saving the grant takes the same serial lock. After
the fix, the delayed test and "a new QR names every route" passed 10 of 10
runs together.
nothing about the deployed relay.

The receipts check uses a fake `execute`; dedupe by the real queue is proved in
`check-queue-lifecycle.mjs` and `check-held-messages.mjs` with a real
`QueueStore`. The browser check's outage and queue answer are fixtures. No
real computer was slept, restarted or disconnected for this.
