# ADR-0322: Squad at rest: windows wait for a change signal, the broker watches the sign-in file, and a check holds the budget

Status: accepted, 2026-12-04. Related: ADR-0123 (bridge and turn
reliability), ADR-0016 (member presence), ADR-0318 (a save dropped as stale).

## Intent

Squad on the Mac should use close to no processor time when nothing is
happening, and its memory should stay level, for a squad the size people
really run: 30 members and a few group chats. "Done" from the person's side:
Squad left open all day does not show up in Activity Monitor, a message from
the phone or a routine still appears as fast as it did, and a later change
that makes Squad busy at rest fails a check instead of shipping.

Proof: one script (`scripts/check-idle.mjs`) that builds that squad, opens the
app, leaves it alone and measures; run on the commit before this work and on
this one with the same script, and then kept in CI with a budget.

## Context

### Method

`node scripts/check-idle.mjs --minutes=N --report-only --json=<file>`:

- starts a bridge (the ownership broker plus the private runtime it forks) in
  a throwaway state folder on free ports, with the built app (`dist/`);
- seeds 30 members and four group chats (8, 12, 6 and 30 members) with 120
  messages each, and opens the 30-member chat in headless Chrome, the way the
  desktop webview opens it;
- waits 45 s, then measures an idle window: CPU of the bridge process tree and
  of the browser process tree from `ps` cumulative CPU time (so bursts between
  samples count), heap after a forced collection in each bridge process and in
  the page, and the page's own counters (style recalcs, main-thread task time,
  DOM nodes, listeners) from Chrome's `Performance.getMetrics`;
- preloads `scripts/lib/idle-probe.mjs` into every bridge process, which counts
  each timer callback that fires by the line that scheduled it and each HTTP
  request by path.

"Before" is commit 64fee76c in its own worktree, with this lane's
`check-idle.mjs` and `idle-probe.mjs` copied in and nothing else changed.
"After" is this lane with `bun run build` run first. Both on the same Mac
(arm64, Node 24.3.0, Chrome headless), 4 December 2026, one after the other.
The machine was not quiet: other work held the load average between 11 and
140 during the runs, which is why the CPU figures come from process CPU time
and why the counters, not the percentages, are the budget (see Consequences).

The `*.json`, `*.cpuprofile` and `*.txt` files named below were the session's
scratch output and are not in the repository; the command above reproduces
each report.

### What Squad did at rest before

Five-minute window (`before-1.json`):

- **The window asked the bridge 265 times a minute.** By path, per minute:
  `/api/ownership/context` 60, `/api/runs` 33, `/api/goals` 24,
  `/api/remote-access/turns` 24, `/api/queues` 24, `/api/members/breaks` 24,
  `/api/work` 16, then `/api/updates/progress`, `/api/notifications`,
  `/api/members/presence`, `/api/workflows`, `/api/workflows/pending` and the
  member's activity at 6 each, and the routines reads, the project observer and
  two status reports at 4 each. Every one was an interval in `src/App.jsx` or
  `OwnershipBootstrap.jsx` that ran whether or not anything had happened.
- **The bridge woke 262 times a minute**, 239 of them one interval: the
  broker's 250 ms tick (`server/ownership/broker.mjs`), which read, parsed and
  hashed the sign-in file on every tick, and again on every request.
- **Every answer re-rendered the app.** Each poll put a new object in React
  state even when it equalled the last. The page did 104 style recalcs a
  minute and spent 6.7% of its main thread in tasks, 5.3% in script.
- **Where the page's script time went** (30 s CPU profile of the idle page on
  an unminified build, `before-unmin.cpuprofile`; 1,587 ms busy of 30,114 ms):
  `getLocaleCopy` 328 ms, the three date formatters in `ChannelStream.jsx`
  (`timeLabel` 166 ms, `dayKey` 144 ms, `fullTime` 116 ms), `ReactionPicker`
  101 ms. `getLocaleCopy` merged an 831-key object on every call, and
  components take it as a default argument, so every render of every message
  row rebuilt it. Each `toLocale*String(locale, options)` builds a new `Intl`
  formatter, three per message per render.

## Decision

1. **A change signal instead of polling.** `server/changes.mjs` notes a change
   when any bridge event fires, when any request other than GET, HEAD or
   OPTIONS succeeds (from any client: this window, another window, the phone
   host, the CLI, MCP), when a run is added to or removed from the run table,
   and when the goals, queues, routines, workflows, remote-access or
   notification stores save. Changes are coalesced for 100 ms and sent as
   `state.changed` on the stream each window already holds open
   (`GET /api/owned/events`), so the signal costs no extra connection.
2. **Polls rest between changes.** `src/lib/bridge-pace.js`: while a member is
   working, a run is live or a reply is streaming, every poll keeps its old
   interval, so progress looks as it did. At rest with the stream open a poll
   waits 30 s, and `state.changed`, the stream reopening, the window becoming
   visible or anything going busy wakes all of them at once. Without the
   stream (a read-only view, or the stream dropped) the old intervals stand.
   Presence keeps its own 10 s poll, so work that starts with no request and
   no event (a timed goal step) still hurries the others within 10 s.
3. **Equal answers keep the old reference** (`keepIfSame`), so React skips the
   render when a poll learns nothing.
4. **The broker watches the sign-in file.** A watch on the file's folder
   reacts to a change at once; the tick slows from 250 ms to 2 s and only
   rereads the file when its stat changed, when the saved credential reached
   its expiry, or every 30 s. A request is still admitted only under the
   current credential: the request path does the same stat check before it
   lets anything through. An identity that does not read that file (a check
   fixture) is read on every tick as before.
5. **The ownership context poll is a safety net** (30 s) while the broker's
   own stream is open, one second otherwise, as before.
6. **One locale copy per locale and one date formatter per format**, cached.
7. **A check with a budget**, `bun run check:idle`, in `bun run ci` after the
   web build and as its own CI job (which builds first, so it measures the
   commit and not the `dist/` last committed). `bun run check:bridge-pace`
   covers the pacing rules, the signal and the caches as pure checks.

## Result

Same script, same squad, same Mac. Five-minute windows
(`before-1.json`, `after-1.json`):

| At rest, app open on the 30-member chat | Before | After |
| --- | --- | --- |
| Requests the window makes, per minute | 264.9 | 51.9 |
| Timer callbacks in the bridge, per minute | 262.1 | 48.4 |
| Bridge process tree CPU | 0.9% | 0.5% |
| Browser process tree CPU | 13.5% | 4.9% |
| of which the page's renderer process | 9.7% | 3.0% |
| Page main-thread task time | 6.7% | 1.6% |
| Page script time | 5.3% | 0.6% |
| Page style recalcs, per minute | 104 | 17.3 |
| Page layouts, per minute | 0 | 0 |

Fifteen-minute windows, for memory (`before-15.json`, `after-15.json`); heap
is live data after a forced collection:

| Memory over 15 minutes at rest | Before | After |
| --- | --- | --- |
| Bridge heap, all processes (MB) | 50.1 -> 53.9 | 50.0 -> 54.2 |
| broker / runtime heap (MB) | 20.9 -> 22.2 / 25.0 -> 27.4 | 20.9 -> 22.3 / 25.0 -> 27.6 |
| Page JS heap (MB) | 37.1 -> 38.5 | 37.1 -> 37.5 |
| DOM nodes / listeners | 6616 / 1557, unchanged | 6616 / 1566, unchanged |
| Bridge tree RSS, start -> end (MB) | 324.5 -> 263.0 | 317.8 -> 341.4 |
| Browser tree RSS, start -> end (MB) | 1114.9 -> 728.8 | 906.1 -> 956.5 |
| Requests / timers per minute | 259.2 / 256.6 | 52.1 / 48.5 |
| Bridge / browser tree CPU | 1.3% / 12.2% | 0.6% / 5.0% |

Memory is the same before and after: this work neither added nor removed
live data at rest. To see whether the heap levels off, one more run of this
commit was left for 40 minutes with a forced collection in each bridge process
every minute (`after-40.json`, `after-40-heap.txt`):

| 40 minutes at rest, after | Start | End |
| --- | --- | --- |
| Bridge heap, all processes (MB) | 50.1 | 54.1 |
| broker heap (MB), minute 1 / 9 / 21 / 39 | 21.8 | 22.1 / 22.3 / 22.5 |
| runtime heap (MB), minute 1 / 9 / 21 / 39 | 25.5 | 27.0 / 27.3 / 28.2 |
| Page JS heap (MB) | 37.1 | 38.6 |
| DOM nodes / listeners | 6616 / 1566 | 6616 / 1566 |
| Bridge tree RSS (MB), minute 5 / 20 / 37 | 325 | 263 / 255 |
| Browser tree RSS (MB), minute 5 / 20 / 37 | 1025 | 733 / 699 |

The bridge heap rises about 2.3 MB in the first nine minutes and then drifts:
about 1.7 MB over the next 30 minutes across the two processes, roughly 3 MB
an hour if it stayed linear. The page's heap rises 1.5 MB in 40 minutes with
the DOM and its listeners unchanged. Resident memory falls over the run as the
system reclaims pages. That run's CPU (1.1% bridge) is not comparable with the
others: the collection every minute is work the bridge does not normally do.

The bridge with no window open (`--no-browser`, three-minute windows,
`before-nobrowser.json`, `after-nobrowser.json`): 256.5 -> 47.7 timer callbacks
a minute, 0.3% -> 0.2% CPU for the tree, heap 44.1 -> 45.0 MB before and
44.3 -> 45.1 MB after. With no window the bridge was already close to idle;
the tick was most of what it did.

The 30 s page profile after the change (`after1.cpuprofile`, minified build):
102 ms busy of 30,080 ms, against 1,587 ms before.

What the 52 requests a minute that remain are: twelve reads at their 30 s
safety interval (2 a minute each), `/api/work` twice over (its own poll
and the routines poll read it), presence and update progress every 10 s, and
the project observer and the window's two status reports every 15 s. The 48
timers: the broker's 2 s tick (30), and 18 from undici socket timeouts and the
runtime's own minute-scale intervals (cloud service, cloud profiles, agenda,
workflows, mail).

## Consequences

- An idle Squad window costs the bridge a fifth of the requests and wakeups
  it did, and the page a quarter of the main-thread time.
- **The budget is on counters, with CPU as a loose backstop.** The check fails
  above 75 requests a minute, 70 bridge timers a minute, 45 page style recalcs
  a minute, 8 MB of heap growth in the bridge or the page, and, as backstops,
  4% page main-thread time, 2% bridge CPU and 7.5% CPU in the page's own
  renderer process (9.7% and 10.3% before; 3.0%, 3.7%, 3.9% and 4.3% after).
  The counters sit between the before and after measurements and do not move
  with machine load. The whole browser tree is reported and not budgeted: on
  one build it read 4.9%, 5.0%, 8.4% and 9.4%, because headless Chrome's own
  browser process moved between 0.5% and 3.9% with the page unchanged. A
  regression that costs CPU without adding a request, a timer or a style
  recalc, and stays under the backstops, passes.
- **A change costs a burst.** Any change wakes every paced poll, so one
  successful write from any client is followed by up to thirteen reads from
  each open window (at most one round every 250 ms per poll). This was chosen
  over per-topic refresh so that a missing topic can never hide an update.
  The request rate while members are working was not measured; the old
  intervals still apply then, and the bursts come on top.
- **A change nothing announces waits up to 30 s** (10 s if it changes
  presence), where it used to wait 1.8 to 5 s. Every store the window mirrors
  announces its saves, and every write request and bridge event does; a future
  store that changes on a timer and forgets `noteChange` would show late, not
  never.
- **The sign-in file watch** depends on `fs.watch` of the folder. Where it
  cannot be set up, the 2 s tick's stat check notices the change, 1.75 s later
  than the old tick at worst. Requests are unaffected: they check the stat
  themselves.

Left undone, knowingly:

- **The real desktop webview was not measured.** The numbers are headless
  Chrome on the built app. WKWebView inside the packaged app, with the window
  hidden or occluded, may throttle timers differently; nothing here was run
  against the installed app.
- **The remaining 52 requests a minute.** Update progress (10 s), presence
  (10 s), the project observer and the two status reports (15 s) still poll at
  rest, and the safety interval is 30 s. Each could move onto the signal;
  none was, because the bridge now spends 0.5% CPU serving all of them.
- **The page's remaining 17 style recalcs a minute and 1.6% main-thread time**
  were not traced to their source.
- **Windows and Linux were not measured.** The CI job runs on Linux and has
  not run yet: this lane was not pushed. Its budgets come from a Mac; the first
  CI run is the test of whether the backstops are wide enough there.
- **Memory is not shown to be bounded.** After the first nine minutes the
  bridge heap still drifts up by about 3 MB an hour and the page's by about
  2 MB an hour, in the one 40-minute run. Whether that is a cache still
  filling or a slow leak was not found out, and it is the same before this
  work (the 15-minute runs match). No run was longer than 40 minutes and none
  had members working. The check's 8 MB heap budget over 90 seconds would
  catch a fast leak, not this.

## What was learnt

- **Most of the idle cost was the window, not the bridge.** The bridge tree
  was 0.9% CPU before; the browser tree was 13.5%. The polls were cheap to
  serve and expensive to receive, because each answer re-rendered a 120-message
  chat whose rows rebuilt a locale table and three date formatters.
- **A default argument can be the hottest line in the app.**
  `copy = getLocaleCopy(DEFAULT_LOCALE)` in a component signature runs on every
  render of every instance.
- **The budgets first committed with this work did not hold, and the check
  failed on its own commit.** Commit cb285a62 set 30 timers a minute, 40
  requests a minute and 3% browser CPU, and its comment said the old bridge
  "ran ~2.4% CPU and served ~150 requests a minute". Rerun on that commit, the
  check read 45.1 timers, 47.6 requests and 8.4% browser CPU and exited 1; the
  five-minute runs read 48.4 and 51.9 after, and 0.9% CPU and 264.9 requests
  before. The broker's 2 s tick alone is 30 timers a minute, so the timer
  budget could never have passed. The budgets and the comment were replaced
  with the measured numbers. Where the earlier figures came from is not
  recorded. With the new budgets the check passes on this commit (46.5 to 50.9
  timers, 49.6 requests, 15.7 to 16.9 style recalcs a minute, in two runs) and
  fails on the commit before on five counts (256 timers, 257 requests, 106
  style recalcs a minute, 7.2% main-thread time, 10.4% page process CPU).
- **The CI job as first written measured the wrong build.** It ran the check
  without building, so it would have opened the `dist/` last committed (the
  repo commits `dist/` only after a merge) and measured the app from before
  the change under test. In `bun run ci` the check also ran before the build.
  Both now build first.
- **A new server module broke a packaging check that hand-builds its
  runtime.** `scripts/check-computer-use-portable.mjs` copies one route file
  into a fixture and imports it from the unpacked archive. The route now
  imports `server/changes.mjs`, so `bun run check:release` failed with
  `ERR_MODULE_NOT_FOUND`. Real packaging copies the whole `server/` folder and
  was never affected; the fixture now copies the route's two server imports.
- **CPU percentages from a busy machine are not a budget.** Process CPU time
  is not wall time, but the browser tree still read 4.9% and 9.4% on one
  build. Counting what wakes the process (timers, requests, style recalcs)
  gave the same answer every run: 45 to 51 timers and 48 to 52 requests a
  minute across six runs after, 252 to 262 and 255 to 265 across four before.

The [0.1.27 PR idle job](https://github.com/autohandai/squad/actions/runs/47714074236/job/146286254023) failed while parsing an empty snapshot after the idle window. Each process was truncating its JSON file before writing its next sample. The probe now writes a temporary file beside it and renames it. The reader still requires fresh samples and applies the same budgets.
### Linux CPU accounting in CI

In the attachment integration PR, the first Linux idle job measured 1% bridge
CPU and the second reported 2.1% over 96 seconds, with 47.4 timer callbacks
and 49.3 requests per minute in the second run. The CPU budget is 2%.
Linux `ps time` displays whole seconds per process. At that window length,
one second of display rounding is about one percentage point. The original
samples cannot distinguish rounding from actual CPU work.

The Linux check now reads cumulative user and system ticks from each measured
process in `/proc` and converts them using `getconf CLK_TCK`. It keeps the
same process trees, idle window and thresholds. macOS supplies fractional
seconds through `ps`. Runner speed can still affect the observed CPU usage.

The Linux run using ticks reported 0.6% bridge CPU, 55.8 timer callbacks
and 49.6 requests per minute. The page process used 5.9% CPU. The existing
budgets passed. [Idle budget run](https://github.com/autohandai/squad/actions/runs/47251057116/job/144766740880)
