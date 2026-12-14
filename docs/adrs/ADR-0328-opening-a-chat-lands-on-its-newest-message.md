# ADR-0328: Opening a chat lands on its newest message, with nothing to wait for

Status: accepted, 2026-12-04

## Context

The owner's report: "make sure we have a nice preloading when loading a chat
session right now shows a blank page before that happens when i select a
member to talk".

### The first diagnosis was wrong

The starting guess was a data wait: the conversation fetched or hydrated
after the route changes, a component returning nothing while it is missing,
or a remount keyed on the member. The plan that followed from it was a
skeleton and a prefetch on hover. None of that is what happens.

- A member's conversation is in the window's memory before React starts.
  `OwnershipBootstrap` reads `/api/owned/browser-state` at boot and
  `messagesByAgent` is plain state after that; channels are the same
  (`messagesByChannel`). Selecting a member fetches nine things (mail,
  threads, model routing, agenda, evidence, activity, warm, transcript,
  focus) and the transcript on screen depends on none of them.
- With every `/api/` reply held back 800 ms and then 1500 ms, a sampler that
  read the DOM on every animation frame found the header, the composer and
  message rows under every sampled point of the transcript in every frame.
  By the DOM, the pane was never empty.

The frames Chrome actually presented said otherwise. A screencast of the
same clicks showed the header and composer of the new member over an empty
transcript, with a "Jump to latest" button, for about a third of a second
(`/tmp/squad-evidence/chat-preload/before/member-long-first-open-*.jpg`).

What was learnt: for "it is blank", read the presented frames, not the DOM.
The DOM was full the whole time.

### The cause

`Conversation` (src/App.jsx) followed the conversation with one effect:
when the newest message's id changed it called
`anchor.scrollIntoView({ behavior: "smooth" })` inside a
`requestAnimationFrame`. The key it compared included the member id, so
opening a different member counted as "a new message arrived". The
conversation therefore mounted at whatever scroll offset the previous chat
had left (or at the top, coming from another page) and then glided to its
end across the entire history. For most of that glide the compositor had no
tiles rastered for where the view was, so it presented the background.

`ChannelStream` had already met this ("Opening #general … left it on
5 July") and made its first jump instant, but "first" meant `lastCount === 0`
on a component that is reused from channel to channel. The first channel
opened instantly; every later one glided, or did not move at all when the
two channels held the same number of messages.

### Measurements

`node scripts/check-chat-preload-browser.mjs` (new): a real bridge in its own
state directory, four members (300, 40, 12 and 0 messages) and two channels
(160 and 8), headless Chrome at 1440×1100, every `/api/` reply held 1500 ms,
one sample per animation frame for 2.6 s after each click plus the presented
frames. Run on this Mac at a load average near 100. Before is the same
script against `origin/main` 527be88a.

| Opening | | new header in a frame | newest message in view | scroll at rest | presented frames with an empty transcript |
| --- | --- | --- | --- | --- | --- |
| member, 300 messages, first time | before | 114 ms | 1432–1446 ms | 1620 ms | 11–20 of 74–89 |
| | after | 31–35 ms | same frame | same frame | 0 |
| member, 300 messages, returning | before | 89–96 ms | 1409–1420 ms | 1592–1633 ms | 15–20 of 52–72 |
| | after | 22–27 ms | same frame | same frame | 0 |
| member, 300 messages, from the Squad page | before | 90–94 ms | 1427–1430 ms | 1612–1620 ms | 10–11 of 50–90 |
| | after | 24–27 ms | same frame | same frame | 0 |
| member, 40 messages | before | 30–31 ms | 1071–1073 ms | 1505–1507 ms | 0 |
| | after | 24–34 ms | same frame | same frame | 0 |
| channel, 160 messages, returning | before | 78–86 ms | 1341–1353 ms | 1575–1590 ms | 0 (least drawn 0.6 %) |
| | after | 74–89 ms | same frame | same frame | 0 |
| member, 300 messages, reduced motion | before | 158–238 ms | 174–302 ms | 218–354 ms | 0 |
| | after | 42–80 ms | same frame | same frame | 0 |

Before, "Jump to latest" was on screen for 63–81 sampled frames of each long
opening. An empty chat opened on its greeting in 21–27 ms before and after.
Ranges are two to four runs of the script.

## Decision

1. **Opening a chat never animates.** The first frame of a member chat, a
   group chat or a channel is its end. In `Conversation` a layout effect
   keyed on the member jumps to the end before paint, and again on the next
   frame and after 250 ms for late layout, unless the view has been moved by
   then: the reader scrolling, or a search hit being brought into view. Moved
   is judged by distance from the bottom, so content that grows is not taken
   for scrolling. The existing effect still
   glides, but only for a message arriving in the chat being read.
   `ChannelStream` does the same, with "first" decided per channel.
2. **A long member conversation mounts its newest messages first.** The
   first render after a member change carries the last 24 messages
   (`CHAT_OPEN_TAIL`); the whole conversation follows in a deferred render
   (`useDeferredValue` on the member id), and the view is put back on the end
   (or on the reader's place, measured from the bottom, if they moved). The
   jump alone removed the blank but still spent 86–120 ms building 300
   messages before the new header could paint (measured by setting the tail
   to 100000); with the newest first that is 22–35 ms.
3. **No skeleton and no prefetch.** There is no wait to cover: the
   conversation is in memory and the newest messages paint in the first
   frame. A skeleton here would flash before content that was always ready.
   Hover prefetch has nothing to fetch. DESIGN.md records the rule for a
   transcript that one day does have to be fetched.

## Consequences

- Selecting a member or a channel shows its newest message at once; the
  "Jump to latest" flash on opening is gone; under reduced motion the first
  frame is also the end, where it used to be the top for one frame.
- The scroll position of a chat is not remembered: every opening is the end.
  That was already where the glide finished.
- Not verified in the installed app's WKWebView. The evidence is headless
  Chrome's presented frames. Playwright's WebKit on this Mac (2388) does not
  match the repository's Playwright (1.57 wants 2227) and nothing was
  downloaded to try it. The cause removed is the glide itself, which no
  longer happens in any engine.
- Channels still build the whole stream before their first frame (74–125 ms
  for 160 messages here). Newest-first was not carried into `ChannelStream`,
  whose threads and reply index are built from the full list.
- The older messages arrive a moment after the newest. While a member is
  streaming a reply, each delta re-renders the conversation and can restart
  that deferred mount, so the history above the newest 24 may arrive late
  (React finishes an expired deferred render after a few seconds). Not
  measured.
- Keeping the place of a reader who scrolls inside that short window is
  implemented but not covered by the check; the check covers a reader who
  scrolls up after the chat has settled.
- A search hit that deep-links to an old message still works:
  `highlightSearchHit` retries for two seconds, by which time the whole
  conversation is mounted, and the later jumps to the end stand down once
  the view has moved. The check opens one and confirms it stays in view.
- All 300 messages are still in the DOM afterwards. The transcript is not
  virtualised.
- Quick Chat's compact conversation gets the instant jump and mounts whole.

Evidence: `bun run check:chat-preload:browser`, red on `origin/main`
(27 failures across the long member, medium member, returning channel and
reduced-motion openings) and green on this change; screenshots of the worst
presented frame per opening in `/tmp/squad-evidence/chat-preload/before` and
`…/after`, with `results.json` beside them.

## Keeping the latest channel result in view after opening (0.1.28)

In `node scripts/check-channel-handover-browser.mjs` the channel opened
at 1280 × 820. Changing to 390 × 820 after the opening jump left 28 px
below the viewport and clipped the command's exit status. The horizontal
overflow check had passed. The message count did not change when text
wrapped or the composer grew, so the opening effect never ran again.

Remember whether the end marker is visible on scroll. Observe the channel
viewport for size changes, and move it to the bottom only while following
the end. Apply the same condition to new messages and the delayed opening
jump. The observer disconnects on channel change or unmount and never
observes individual rows. This avoids polling long transcripts. It leaves
the browser in charge of where older text wraps and does not promise that
a particular line will keep its exact screen coordinates.

The same production check now measured 0 px below the viewport at both
390 × 820 and 390 × 550. After a scroll to the first message, resizing
to 390 × 590 kept the top at 0. These measurements are from Chromium.

## Explicit message targets win over opening at the end (14 December 2026)

The Web checks job in [main run 49217716414](https://github.com/autohandai/squad/actions/runs/49217716414)
reached Eva's chat but advertised turn 14 instead of showing turn 4.
The first local repeat failed on cold start at turn 6. The route was
correct in both cases. To distinguish missing transcript data from a
scroll race, a local run of the continuity browser fixture recorded each
scroll target with Chrome running at a CPU throttling rate of 3.

The trace showed a centre scroll on the correct article at 4737 ms, then
an end scroll at 4738 ms. The browser delivered the scroll event after
both calls. Waiting 350 ms before a search highlight could still overlap
the final 250 ms adjustment scheduled when the full transcript mounted.
Increasing either delay would leave the ordering dependent on render time.

The message reveal now tells its own scroll viewport synchronously to
preserve the requested position. A queued follow-to-end frame checks the
reader's position again. Opening a chat without a target retains the usual
end position. A turn absent from the loaded history still falls back to
the newest message. The event is local to the mounted transcript and
depends on that viewport staying an ancestor of the target.

The original browser check passed after the change, as did three runs
at the same reduced CPU speed. The fixture covers warm and cold opens
with a simulated phone and shell. It does not exercise a physical Handoff.
