# ADR-0326: Scheduled jobs: a member's routine runs once on wake, says it ran late, and is managed from the phone

Date: 2026-12-04 · Status: accepted · Lane: lane/scheduled-jobs (phone: squad-mobile ADR-0044)

## Intent

"Every weekday at 8, Mara summarises overnight issues." A member runs a
saved instruction on a schedule on the Mac by itself. The answer arrives as a
normal reply in that member's chat, with a notification.

Done, from the person's side:

- They can set it up on the Mac or on the phone in a few taps, with plain
  choices: every day, every weekday, one day a week, chosen days, every few
  hours. They see the rule in words and when it runs next.
- At 08:00, with Squad closed and the Mac awake, it runs on the member's own
  engine and permissions. The answer is in the chat and a notification says so.
- If the Mac was asleep at 08:00, it runs once when the Mac wakes, not once
  for every time it missed, and the chat says it ran late.
- Two runs of one job never overlap. They can pause, resume and delete a job,
  and see its last runs.

Proof planned before the code: bun unit tests for the schedule math with an
injected clock; an end-to-end check that a job made through the phone's host
commands one minute ahead runs on a real bridge and posts the reply; a
simulator UI test on the phone against the fixture host (phone ADR-0044).

## What already existed

The brief pointed at `cards.mjs` ("a proposed automation"),
`notify/policy.mjs`, `agent-channel-actions.mjs` and `tasks`. Most of the
feature was already built. It was not obvious from those files:

- **Member routines (ADR-0110)**: `server/routines/schedule.mjs` (kinds once,
  weekdays, interval, monthly, yearly, cron; IANA zones through Intl;
  spring-forward moves forward; fall-back runs once), `server/routines/store.mjs`
  (`routines.json`, atomic writes, 40 runs of history),
  `server/routes/routines.route.mjs` (the CRUD routes, preview, run now, skip
  while a run is active, run limit, app dispatch when the bridge doesn't know
  the member). It has no timer of its own: it ticks with the one workflows
  scheduler (`registerTickParticipant`).
- **Schedules from chat**: the `schedule` SQUAD_ACTION becomes a proposal
  that the person confirms in Squad (ADR-0110). It also appears on the phone
  as a `cards.mjs` card. So "ask the member in chat" already works, and this
  lane adds nothing to it.
- **The answer in the chat**: a routine runs in an ephemeral session. The
  desktop folds `run.reply` into the member's chat
  (`reconcileAutomationReplies`, ADR-0268), and later turns see it.
- **The desktop notification**: `run.finished` for a routine run carries
  `routine: true` and the reply. `notify/policy.mjs` makes that
  "Member · Title" with the reply as the body.
- **The desktop editor**: Automations, with plain-English drafting
  (ADR-0125/0254), `RoutineSchedule.jsx` and `RoutineRunRow.jsx`.

There is still one scheduler. This lane changes how it catches up and adds
what was missing.

## Context: what was wrong, with evidence

**Catch-up looked at the wrong occurrence.** `tickRoutines` compared only
`nextAt` with now. If `nextAt` was more than 12 hours old, it recorded that
one occurrence as missed and moved `nextAt` to the next occurrence after now.
For a daily 08:00 job on a Mac asleep from Friday evening to Monday 09:00,
`nextAt` was Saturday 08:00, 49 hours old. It was recorded as missed and the
next run was set to Tuesday. Monday's 08:00, only an hour late, never ran.
This comes from reading the code path. The new test "asleep Friday evening to
Monday 09:00…" pins the correct behaviour. Nothing told the member or the
person that a run was late.

**The phone had no way in.** The host offered only proposal cards. There was
no list, no create and no pause. A routine's answer was folded into the chat
only by the desktop window, so the phone's `conversation` (built from the
bridge's chat runs, `transcriptFromRuns`) never showed it.

**There was no hook for other notifiers.** iPhone push (lane/push-approvals)
needs to hear "a job finished" without depending on the bridge's event bus.

## Decision

1. **`catchUp(schedule, nextAt, now, { maxLateMs })`** in `schedule.mjs`
   (pure). It walks forward from `nextAt` to the latest occurrence at or
   before now, runs that one if it is no more than 12 hours old, and counts
   the earlier ones as missed. A run more than 2 minutes behind is `late`.
   `tickRoutines` uses it. The result is one `missed` record ("Missed 2
   earlier times from Sat 5 Dec… the Mac was asleep or Squad was not running.
   It ran once, for the latest.") and one run with `lateMinutes`. The 12-hour
   window, skip-while-active and the run limit are unchanged.
2. **A late run says so twice.** The member's prompt gets one line ("It was
   due at Mon 7 Dec 08:00 and is starting 1 hour 10 minutes late, because
   this Mac was asleep…; do the work as of now"), so "overnight" means
   overnight. The person sees a fixed label that does not depend on the
   model: in the desktop chat, "Scheduled · Overnight issues · ran 1 hr 10
   min late" (`automationReplyLabel`); in the run list, "Ran 70 min late";
   on the phone, the same label (contract 0.16).
3. **A removed member's job pauses** the first time it comes due, with a
   skipped record ("this member is no longer in the Squad"). Jobs from the
   phone also require the member to exist (`member()` in the host).
4. **`server/routines/finished-hook.mjs`**:
   `onScheduledJobFinished(listener)`. It is announced once per finished
   routine run, after the run is saved, for bridge and app-dispatched runs:
   `{ jobId, runId, memberId, memberName, title, status, trigger, preview,
   reason, scheduledFor, finishedAt, lateMinutes }`. Listener failures are
   logged and contained. Nothing in this lane registers a listener; the push
   lane does.
5. **Phone host, contract 0.16, capability `jobs`** (`server/mobile/jobs.mjs`,
   `adapter.mjs`). The commands are `jobs`, `job.preview`, `job.save`
   (create, edit, pause and resume through `enabled`), `job.delete` and
   `job.run`. `job.save`, `job.delete` and `job.run` are receipt-protected.
   The phone uses a small schedule shape: `repeat` daily | weekdays | weekly |
   days | hours, `time`, `days`, `everyHours`, `timeZone`. It maps onto the
   existing `weekdays` and `interval` kinds. Any other kind reads as `other`
   and is only replaced when the person picks a new schedule. A new job uses
   the member's last workspace (as `message` does) and the phone's zone. The
   `conversation` command adds job results (completed or failed, last two
   days, not channel-bound) as turns with an empty prompt and `job`, but only
   when the phone sends `jobs: true`, so older phones never get an empty
   bubble. The snapshot gives each member `latestJob`, and a job result
   counts toward `lastMessageAt`.
6. **Desktop presets**: a "Quick picks" row in the schedule editor
   ("Weekdays at 8:00", "Every day at 9:00", "Mondays at 9:00", "Every 2
   hours"). Each one fills the same draft the Repeat control edits. A
   one-day weekdays rule reads "Every Monday at 09:30".

## What was run

- `bun test test/scheduled-jobs.test.mjs`: 16 pass, 50 expects, 104 ms.
  Covers weekdays in Auckland, weekly wording, every 2 hours through the New
  York fall-back, 08:00 across the Auckland spring-forward, the gap and
  fall-back edges, and catch-up: on time, not yet due, asleep 06:00–09:12
  (one run, 72 minutes late), asleep Friday to Monday (one run for Monday, 2
  missed), hourly asleep 7½ hours (one run, 7 missed, never 8 runs), 13
  hours late (nothing runs, one missed), across the London fall-back, and a
  `once` job that slept past its time. Two more cover what the desktop
  shows: the chat label ("Scheduled · Overnight issues · ran 1 hr 10 min
  late") and the quick picks (each fills the draft and is recognised
  afterwards; "Every 2 hours" starts at the next whole hour in the job's
  zone).
- `node scripts/check-scheduled-jobs.mjs` on a real bridge from this
  worktree (isolated state dir, the offline mobile fixture engine, the real
  clock, 1 s tick), through sealed phone packets: pair; `jobs` capability;
  `job.preview` reads "Weekdays (Mon–Fri) at 08:00"; `job.save` makes
  "Every day at 00:36" (Pacific/Auckland) one minute ahead; an unknown member
  is refused. The bridge ran it at `11:36:00.209Z`, 209 ms after its minute,
  on the bridge with the app closed, and it completed. `conversation` with
  `jobs: true` has the reply as a prompt-less turn; without it the chat is
  unchanged. The snapshot names the newest result and moves the chat up. The
  desktop notification read "A member · Overnight issues — Overnight summary:
  2 new issues, none urgent." Pause and resume work. Then the bridge was
  stopped with the job's occurrence set 70 minutes in the past and started
  again. It ran once, 70 minutes late, the member's prompt said so (the
  fixture echoes "(This ran late.)"), the phone's turn carries
  `lateMinutes: 70`, and the next run is tomorrow. Delete works. 14 checks
  passed.
- `bun run check:routines` (39 checks, the ADR-0110 bridge half included),
  `check:automation-replies`, `check:bridge-imports` and `check:jsx` pass.
- All of the above was run again on 4 Dec after the lane was resumed, with
  the same results. `bun run check:mobile` now ends with
  `check-scheduled-jobs.mjs` and passes whole (exit 0, "14 scheduled-job
  checks passed" as its last step); the first time it had been run before
  that check was added to it.
- The phone half passed on a simulator the same day (squad-mobile ADR-0044):
  a job made in the phone's form, saved, paused and resumed against the
  fixture host, then a 70-minute-late result as a banner and as "Scheduled ·
  Overnight issues · ran 1 hr 10 min late" in the chat. That run is against
  the fixture host, which copies this contract; the phone app has not been
  run against this bridge. `check-scheduled-jobs.mjs` is what exercises the
  real host, through the same sealed packets the phone sends.

## Consequences and what was knowingly left undone

- **A sleeping Mac still runs nothing.** The bridge does not schedule a
  wake (`pmset schedule`/IOPM) or keep the Mac awake. "Runs on time when the
  Mac is awake; once on wake otherwise" is the contract. A job asleep past
  the 12-hour window is recorded as missed, not run. A Monday summary at
  21:00 would mislead more than it helps.
- **Sleep and a stopped Squad look the same** to the bridge: both are a late
  tick. The words say "asleep or Squad was not running".
- **The phone's schedule choices are deliberately few.** Monthly, yearly,
  once, minute intervals and cron stay on the desktop. The phone shows them
  in words and can pause, rename or delete them.
- **Job results on the phone** are those of the last two days, merged into
  the newest 30 chat turns. A result older than the oldest turn shown is left
  out rather than shown out of order. Results posted to a channel
  (`destination`) stay in the channel.
- **Notification names** come from the desktop's status file. On the test
  bridge, which never ran the app, the title read "A member · …". The real
  app writes names. The push hook passes the member's own name from the
  channel-action record.
- **The finished-job hook is in-process.** Listeners registered before
  `init` hear everything after it. Results from before a bridge restart are
  not replayed to them.
- **A member removed while a job is running** is not stopped mid-run. The
  job pauses the next time it comes due.
- **`latestJob.preview` is the reply's Markdown** with whitespace
  collapsed, cut at 140 characters. The phone removes the marks before it
  shows a banner (squad-mobile ADR-0044); the host does not. A push built
  from the finished-job hook's `preview` has the same raw text to deal with.
- The quick picks row and the late labels on the desktop have unit tests
  for their words and their draft (added when the lane was resumed; the
  first pass had none) and pass `check:jsx`. They were not looked at in a
  running window.
- The desktop presets are four fixed rules with English labels, like the
  rest of `RoutineSchedule.jsx` (`src/locales.js` not extended).
- The test fixture engine (`scripts/lib/mobile-fixture.mjs`) now answers a
  routine prompt with a fixed summary. Other mobile checks never send one.

## What was learnt

- The first reading of the brief, that Squad might need a scheduler, was
  wrong. ADR-0110 had built one, with DST, history and skip-while-active, and
  a chat path for proposals. The real gaps were the catch-up rule, the phone
  and a hook. Searching for "schedul" under `server/` found it in one step;
  the files the brief named did not.
- The catch-up bug only shows when a schedule has an occurrence inside the
  gap. Weekdays-only jobs hid it across a normal weekend, because Friday's
  run already advanced `nextAt` to Monday. A daily job showed it at once.

During 0.1.27 CI the paired phone’s conversation already contained the completed job, while its first subsequent snapshot omitted the latest job field. The snapshot can omit routine data when a read is temporarily unavailable. The phone refresh check now requires the exact run and completion time within a bounded refresh window.

The wake check also wrote its simulated missed time before stopping the bridge, leaving the fixture open to a concurrent store write. It now makes that edit after shutdown and before restart, in the owner’s dataset. All 14 scheduled-job checks passed with that sequence.
