# ADR-0329: The phone is told what each member is doing, and its Live Activity is updated while it is away

Status: proposed on `lane/lockscreen` (bridge and phone host) and
`lane/lockscreen-api` (Squad API, stacked on `lane/push-approvals`),
4 December 2026. Phone side: squad-mobile ADR-0046 (Live Activities) and
ADR-0047 (widgets). Host contract 0.19. Implemented, not deployed: the Squad
API part needs ADR-0324's APNs key, a deploy and the D1 migration
`0009_mobile_activity_tokens.sql`, all left to the owner.

## Intent

What the person wants: after asking a member for something from their
iPhone, to see on the Lock Screen and in the Dynamic Island that the member
is at it, what it is doing ("Mara: running tests, 3 of 5"), whether it waits
for them, and how it ended; and on a widget, who is working and who replied.

Done, from their side: what the phone shows is what happened on the Mac, no
more. A step count appears only when the member really reported steps.
Nothing a member wrote reaches a locked screen or Apple.

How it is proved: `scripts/check-mobile-activity.mjs` (the tracker and the
push decisions, with a controlled clock), an assertion in
`check-mobile-host.mjs` on a turn run through the real queue, and
`services/squad-api/test/activity-push.test.ts` against the Worker as
deployed with Apple faked at its own hostnames.

## Context (what was there)

- A phone's `snapshot` said `presence: working` and nothing about what the
  work was. The newest message's time travelled, its words did not.
- Every chat turn already streams what a lock screen needs:
  `tool_start` with the tool's name and arguments, `progress` with the
  checklist the member reported (`server/work-progress.mjs`, which "never
  invents progress"), `permission_request` and `question_request` when the
  turn waits for the person, and `done` or an error. All of it went to the
  window that started the turn and nowhere else.
- Bridge events are not the place for this: every event is appended to the
  audit trail (`audit.route.mjs` listens to `*`) and counts as a change for
  open windows (ADR-0322). A tool call is neither.
- ADR-0324 (unmerged, `lane/push-approvals`) built the path from this
  computer through the relay to APNs and documented a seam for Live
  Activities: a token with a purpose, a new kind, and the limit that a Live
  Activity push cannot be sealed.

## Decision

1. **A tracker fed by the turn's own stream** (`server/member-activity.mjs`).
   `executeChatTurn` calls `memberActivity.begin(memberId)` and wraps its
   stream once; every event still reaches the window untouched. The tracker
   keeps, per member, the current turn: a state (`working`, `waiting`, `done`,
   `failed`, `stopped`), a stage, step counts, and when it started and ended.
   - **Stage is one of ten fixed words** (`thinking`, `reading`, `editing`,
     `running`, `testing`, `searching`, `computer`, `planning`, `delegating`,
     `writing`), chosen from the tool's name (and, for a command, whether it
     is a test runner). An unknown tool keeps the stage before it. The
     member's own words (a step's title, a command) never leave the tracker.
   - **Steps come only from a reported checklist** of two or more items;
     cancelled items are not counted, and a failed or stopped turn reports
     none.
   - **Waiting** is a permission or a question sent to the person; the next
     thing the engine does ends it.
   - A finished turn stays readable for ten minutes, so a phone that was away
     learns how it ended. Always-on agenda runs and automation drafts
     (`quietRun`) are never tracked: nobody asked for them. A second turn for
     a member already at work does not take over the first.
   - In memory only. A bridge restart forgets every turn, which is also when
     every turn has died.
2. **The snapshot carries it** (capability `activity`): each member may have
   `activity {id, state, stage, stepsDone?, stepsTotal?, startedAt, endedAt?,
   asked}` and `lastMessage {from, text}` (the newest finished message, 140
   characters). `asked` is true for the phone that sent the message or task
   the turn answers: the adapter tells the tracker before it queues a phone's
   `message` or `delegate`, and the next turn of that member that starts is
   that phone's. Nothing in `activity` changes with time alone, so ADR-0320's
   refresh deltas stay "unchanged" between real changes.
3. **Live Activity pushes** (`server/mobile/activity-push.mjs`, capability
   `activityPush`). The phone sends its tokens with `activity.register
   {purpose, token, environment}`: `activity-start` (may start an activity,
   iOS 17.2 and later) and `activity:<key>` (one running activity; key =
   first 32 hex of SHA-256(computer id / member id), ADR-0324's thread hash).
   The computer hands them to the relay and remembers only that the relay
   holds them. On each tracker change:
   - a phone with the activity's token gets `update`, or `end` with how long
     the result stays (done 5 min, failed 30 min, stopped 1 min);
   - the phone that asked, with a start token and no activity yet, gets
     `start`, once per turn;
   - **only while the phone is away** (not seen for 12 s, ADR-0324's rule),
     because an open phone updates its own activity. The result is the
     exception: `end` always goes, since ending twice is harmless and a phone
     that left the app a second ago would otherwise never hear;
   - a change of state goes at once at priority 10; a step or stage change
     goes at most once every 15 s per activity at priority 5, the latest
     winning; while nothing changes one priority-5 push every 4 minutes keeps
     the phone's five-minute "no news" from showing during a long quiet step;
   - a token Apple calls gone, or one the relay does not have, is forgotten;
     a relay without the routes or without an APNs key pauses pushing for an
     hour.
4. **The Squad API** (`lane/lockscreen-api`): `PUT
   /v1/mobile-relays/:room/devices/:device/activity-token` and `POST
   …/activity`, authenticated and scoped as ADR-0324's routes, with tokens in
   a new D1 table `mobile_activity_tokens` keyed (route, device, purpose).
   The request schema is strict: an event, the key, a content state whose
   `phase` and `stage` are enums, counts, whole-second times, a priority.
   **A computer cannot send a name or a sentence**; the two alerts Apple
   requires or that light the screen are fixed words ("A member started
   working.", "A member is waiting for you."). Sent with push type
   `liveactivity` to topic `<bundle>.push-type.liveactivity`, reusing
   ADR-0324's provider token. Its own allowance in the Durable Object, 20 a
   minute and 300 an hour per phone, so an hour of progress cannot use up the
   notifications a permission question needs. An ended activity's token is
   deleted; at most eight activity tokens are kept per phone.

### What the seam of ADR-0324 gave, and where this differs

Reused unchanged: who may push (the relay's authenticated control route and
its "paired" check), `providerToken`, the gone-token clean-up, the 12-second
presence rule, the member hash.

Different from what the seam sketched:

- **A command of its own (`activity.register`) and a table of its own**, not
  a `purpose` on `push.register` and a column in `mobile_push_tokens`. This
  lane was not to merge the push lane, and `push.register`, the notifier and
  that table exist only there. Standing apart, the bridge half merges onto
  main with or without the push lane, and the API half touches the push
  lane's files in three small places (an import, the routes, two clean-up
  lines). The cost: two registration commands and two token tables.
- **Not a new `PushKind`.** The alert kinds carry a sealed body and fixed
  visible words; a Live Activity push carries a clear content state and
  usually no words. One schema for both would have made every field
  optional.

## Consequences

- **Not deployed and not proven against Apple**, like ADR-0324, and it
  cannot work before that ADR's key, deploy and migration plus this one's
  migration. Nobody has seen a push start or update an activity on a real
  iPhone.
- **Apple and the Squad API see, per update**: that some member (a hash) of
  some computer is in some state and stage, its step counts and start time.
  Not who, not what on. A person who considers "running tests, 3 of 5" itself
  private can turn Live Activities off on the phone, which withdraws the
  start token.
- **Coarse stages.** Ten words; `testing` is recognised from the command
  line by a list of common test runners and will miss others (they read
  "Running a command").
- **Remote members** (turns proxied to another bridge) and runs that do not
  pass through `executeChatTurn` report nothing.
- **Tokens are remembered in memory** on the computer. After a bridge
  restart it does not know which phones can be started until they open Squad
  again; running turns died with the restart anyway.
- **"Asked" is a claim on the next turn**, not a link to the exact queue
  item: a message sent while the member is busy marks the next turn that
  starts for that member.
- The keep-alive costs up to 15 pushes an hour per followed turn; they are
  priority 5, which Apple does not budget.
- `lane/lockscreen-api` must be merged after `lane/push-approvals`.

## What was learnt

- The first stage classifier matched substrings and called `something_else`
  "reading" because it contains "ls". It now splits the tool's name into
  words (`run_command`, `TodoWrite`, `mcp__shell__exec`) and matches whole
  words; the check that caught it is kept.
- The first design extended `push.register` and merged the push lane under
  this one; the merge was refused. Asking what was truly needed from that
  lane gave a smaller answer than assumed (see "where this differs").
- A phone's claim on a turn must be recorded before the queue takes the
  message: the queue can start the turn inside the same request, and a claim
  recorded afterwards arrived after `begin` and marked nothing. The host
  check runs a delegated task through the real queue and asserts `asked`.

## Evidence (what was run, 4 December 2026)

- `node scripts/check-mobile-activity.mjs`: ok. Stages from tool names; no
  steps without a checklist; one turn from start to done as the asking phone
  and another phone see it, with the step title "Secret plan step" absent
  from the reply; an unchanged turn is `unchanged` for the refresh delta
  eight seconds later; failed, stopped, quiet and overlapping turns; the push
  decisions under a controlled clock: start only for the asking phone and
  once, update after the activity's token arrives, two changes inside 15 s
  sent as one, a wait at priority 10 at once, one keep-alive after 4 minutes,
  silence while the phone is on screen, the result with a 300 s dismissal,
  nothing after the end, a 410 forgets the token, a missing route pauses.
- `node scripts/check-mobile-host.mjs`: PASS, including the new assertion
  that a task delegated from the phone and run through the real queue (offline
  fixture engine) is reported as `activity.state: done`, with a known stage,
  `endedAt >= startedAt` and `asked: true`.
- `bun run check:mobile`: every script passes.
- `lane/lockscreen-api`, `services/squad-api`: `npx tsx --test
  test/activity-push.test.ts`, 3 tests pass (payloads; a name, a sentence or
  an unknown stage refused with 400; on the Miniflare Worker: start goes to
  the start token on the sandbox host at priority 10 with `attributes {key}`,
  an update to the activity's token at priority 5 with the content state
  byte for byte, another account 404, extra words 400, end deletes the token,
  410 deletes and reports, withdrawing the start token, 429 after the
  allowance, revoke deletes). `npm test`: 66 tests, 64 pass, 2 skipped
  (env-gated, as before), 0 fail. `npx tsc --noEmit`: clean.
- Not run: the full `bun run ci`; anything against real APNs.
