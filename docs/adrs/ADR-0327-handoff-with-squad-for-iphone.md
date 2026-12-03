# ADR-0327: Handoff between Squad on the Mac and Squad for iPhone

Status: proposed on `lane/handoff`, 4 Dec 2026, for the lead's review.
Related: squad-mobile ADR-0045 (the iPhone half of the same payload),
squad-mobile ADR-0037 (the route Siri, Shortcuts and Spotlight open a chat
through), ADR-0323 (Share to Squad on the Mac).

## Intent

What the person asked for: start a chat with a member or a group at the desk
and pick it up on the iPhone at the same message, or the reverse.

Done, from their side: with Squad open on a member's chat on the Mac, the
Squad icon appears in the iPhone's app switcher, and opening it lands in that
member's chat on that paired computer, scrolled to the same message. With the
chat open on the iPhone, Squad's icon appears at the end of the Mac's Dock,
and clicking it opens the same chat at the same message.

How it is proved here: unit tests for building and reading the payload in
three languages on the same cases, native tests that put the payload through
a real `NSUserActivity` and through the app delegate's methods, and the real
web app on a real bridge with its own state directory, advertising and
landing. What is not proved here is said under Consequences: the system
carrying the activity between two devices.

## Context

What was there before: nothing. The Mac app declared no
`NSUserActivityTypes` (checked on the installed 0.1.26:
`PlistBuddy -c "Print :NSUserActivityTypes"` answers "Does Not Exist").

**How Handoff pairs two apps.** Apple's Handoff guide: "A user activity can be
continued only in an app that has the same developer Team ID as the
activity's source app and that supports the activity's type", and "Such apps
must either be distributed through the App Store or signed by the registered
developer." The type is a string each app lists under `NSUserActivityTypes`.
Bundle ids need not match, and there is no entitlement, capability or
developer-portal step. The installed Mac app is
`ai.autohand.squad`, "Developer ID Application: Autohand AI Limited
(J59GX2DRN2)", hardened runtime, notarized (`codesign -dvv`); the iPhone app
is `ai.autohand.squad.mobile` under the same team. So the signing we already
ship is the signing Handoff asks for. The system also requires both devices
on the same iCloud account, Handoff switched on, and Bluetooth and Wi-Fi on.

**The app delegate is tao's, and it says no.** The Dock's Handoff icon
reaches an app through `application:continueUserActivity:restorationHandler:`
on the application delegate. Tauri's window layer (tao 0.35.3,
`platform_impl/macos/app_delegate.rs`) implements that method and
`application:willContinueUserActivityWithType:`, and both answer yes only for
`NSUserActivityTypeBrowsingWeb` (universal links). Any other type gets NO,
which tells macOS the app cannot continue it. Tauri has no hook for other
types.

**Two ids for one message.** The phone knows a member turn by its request id.
This window draws the same turn as two rows, `<request id>-u` and
`<request id>-a`, or under other ids when the turn was sent from the phone.
Group messages have one id on both sides.

**"Handoff" was taken.** In this app a handoff is one member passing work to
another (`src/lib/handoffs.js`). The modules here are named chat continuity.

## Decision

1. **One activity type, `ai.autohand.squad.chat`**, listed under
   `NSUserActivityTypes` in both apps.

2. **The payload is ids and the computer's name, never text of the chat.**
   `userInfo` is `v: 1`, `computer` (this computer's phone-pairing id, the id
   the phone holds for it), `kind` (`member` or `group`), `chat` (the member's
   or group chat's id), and optionally `message` (the member turn's request
   id, or the group message's id) and `computerName`. Ids are 1 to 200
   printable ASCII characters; the name has control characters removed and is
   at most 100 characters. A reader refuses anything that is not exactly
   version 1 with usable ids; an unusable message id or name is dropped and
   the chat still opens; unknown keys are ignored. Well under Apple's "3KB or
   less". `src/lib/chat-continuity.js`, `src-tauri/src/chat_continuity.rs` and
   the phone's `SquadMobileCore/Handoff.swift` each implement it, and their
   tests use the same cases.

3. **Advertise the chat on screen, at the message being read.** The web app
   tells the shell (`squad_set_chat_continuity`) which chat the main window
   shows: a member's direct chat or a group chat, never a channel, a thread
   or Quick Chat. The message is the lowest one in view, measured 400 ms after
   a scroll or a new message, not on a timer. It advertises only when someone
   is signed in, the window is visible and at least one phone is paired with
   this computer, and stops otherwise. The shell keeps one `NSUserActivity`,
   eligible for Handoff only (not Search, not public indexing), updates it in
   place while the chat stays the same, and invalidates it on sign-out and
   reset.

4. **Receive by putting our two methods on tao's delegate class.**
   `class_replaceMethod` swaps in implementations that take a Squad chat and
   pass every other type to tao's originals, so universal links keep working.
   An arriving chat becomes the app route `/continue?v=1&computer=…&kind=…
   &chat=…[&turn=…][&computerName=…]`, through the route path deep links
   already use, including the cold start where the page has not loaded yet.

5. **The web app decides where it lands**, once it knows its members, its
   group chats and which computer it is. The chat opens through the existing
   `?message=` deep link, which now also finds a member turn by its request
   id. If the chat belongs to another computer, or the member or group is
   gone, the app opens where it otherwise would and says why in one line
   above the chat, which leaves by itself after 12 seconds. A message this
   window does not hold opens the chat at its latest message, without a
   notice.

## Consequences

- **Not proved: Handoff itself.** Nothing here shows macOS advertising the
  activity to an iPhone or delivering one from it. That needs the signed,
  notarized app and a real iPhone on the same iCloud account; a development
  build has no Team ID and the simulator does no Handoff. The brief also
  ruled out replacing the owner's installed app. The device check below is
  the proof still owed.
- **Developer ID is taken on Apple's word.** The guide says "signed by the
  registered developer", and the Mac app carries no `application-identifier`
  entitlement because Developer ID apps don't need one. If the device check
  fails with everything else right, this is the first thing to look at.
- **The swizzle is tested against a stand-in for tao's delegate**, a class
  with the same two methods and the same answers, not tao's own class in a
  running app. If tao renames its delegate methods or starts handling other
  types, our methods still chain to whatever is there, but the test will not
  notice a change in tao.
- **Left out:** channels (the phone has none), reply threads, Quick Chat, and
  a chat open in a second window. Only the main window advertises.
- **Left out:** a chat on a computer this Mac is not. The notice names the
  other computer; it does not open a remote Squad.
- **The title travels.** `NSUserActivity.title` is "Chat with <member>" or
  the group's name, so the other device can label the icon. That is a name,
  not chat text, but it is more than ids.
- **A phone must be paired to advertise.** Someone who pairs a phone while a
  chat is open is picked up at the next chat change, not at once.
- **One more `/api/mobile/status` request** each time the open chat changes
  in the Mac shell.
- The first message of a brand-new chat has no turn to point at; the phone
  opens the chat at its latest message.

## What was learnt

- **`message` was already spoken for.** The first `/continue` route carried
  the turn as `&message=`. The app reads `message` on every route as "scroll
  to this row" and strips it, so the turn was used up on `/continue` and the
  chat opened at its latest message. The browser check caught it (the window
  landed on `…?member=…&message=…` and stayed at turn 14); the parameter is
  now `turn`. The unit check had passed, because it tested the route in
  isolation.
- **A chat opened with a glide to its latest message** (before ADR-0328,
  which landed on main while this lane was open and removed it), and a row passes
  through the window on the way. The first version of the browser check read
  "turn 4 is on screen" mid-glide and passed for the wrong reason, with a
  screenshot showing turns 1 to 3. The check now waits for the scroller to
  rest and measures inside the scroller, not the window.
- **Rust's standard library has no Unicode general categories.** The id rule
  was first "letters, numbers, punctuation, no spaces" in the Unicode sense,
  easy in Swift and JavaScript and not in Rust without a new dependency.
  Squad's ids are ASCII, so the rule became printable ASCII in all three.
- tao's delegate refusing every non-web activity was not in Tauri's
  documentation; it was found by reading tao's source.

## Evidence

Run on 4 Dec 2026 in this worktree, Rust 1.97.1, macOS 27.2.

- `cargo test --locked --manifest-path src-tauri/Cargo.toml chat_continuity --
  --test-threads=1`: 11 passed. Four are native: the payload through a real
  `NSUserActivity` and back, strict reading of what another device sends, a
  Squad chat reaching the handler while a web-browsing activity reaches the
  original methods, and a delegate without the methods gaining them.
- `cargo test … deep_link`: 5 passed (a `/continue?` route survives a cold
  start).
- `bun run check:chat-continuity`: passed. Payload cases shared with the
  phone, the route, landing for another computer, a removed member and a
  missing group, the message in view, and the shell client.
- `bun run check:chat-continuity:browser`: passed, and again after merging
  main with ADR-0328. The app served from source by a development bridge, in
  headless Chrome, on a bridge with a temporary state directory, two members with 14
  turns each and a group chat. It advertises the latest turn, then an earlier
  one after scrolling (by request id, with drawn ids that differ), the group
  chat as a group, and nothing on Settings; `/continue` lands on the chat and
  turn with Squad open and as the first page; a turn not held opens the
  latest; another computer, a removed member and a missing group each say
  why. The shell's `invoke` and the paired phone are stand-ins. Screenshots:
  `/tmp/squad-evidence/handoff/mac-1…mac-6`.
- `bun run check:jsx`, `bun run build` with `bun run check:render`,
  `bun run check:mobile`, `bun run desktop:check`, `bun run
  check:attention-badge`: passed. The full `bun run ci` was not run.

## The device check (owner)

Needs a release build of both apps, the Mac and the iPhone on the same iCloud
account with Handoff, Bluetooth and Wi-Fi on, and the phone paired with this
Mac in Squad.

1. On the Mac, open a member's chat in Squad and scroll up a few messages.
   On the iPhone, open the app switcher: a Squad banner, "From <Mac's name>",
   should sit at the bottom. Tap it. Squad should open that member's chat at
   that message.
2. On the iPhone, open a different member's chat and scroll up. On the Mac,
   Squad's icon with a small phone badge should appear at the right end of
   the Dock. Click it. Squad should show that chat at that message.
3. Quit Squad on the Mac, repeat step 2, and check it starts and lands in the
   chat. Then go to Settings in Squad on the Mac and check the banner leaves
   the iPhone's app switcher within a few seconds.
