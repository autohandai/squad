# Can Autohand Squad ship on the Mac App Store?

Research only, 2 December 2026. Nothing was built, run, signed or changed in
App Store Connect or the developer portal. Read: `src-tauri/tauri.conf.json`,
`src-tauri/entitlements.plist`, `src-tauri/Info.plist`,
`scripts/build-native-shell.mjs`, ADR-0070, 0162, 0211, 0247, 0248, 0255,
0282, ADR-0307 on `lane/notarize`, `server/harness/*`, `server/acp/registry.mjs`,
`server/connectors/registry.mjs`, `server/automatic-updates.mjs`, and
`~/Developer/autohand/squad-mobile/project.yml`.

## Verdict

1. The full Squad cannot ship on the Mac App Store. Its core job (start Codex,
   Claude Code, Pi and npx/uvx agents from the user's PATH, run git and
   toolchains in any folder, drive other apps through Accessibility) is what
   the App Sandbox and guidelines 2.4.5 and 2.5.2 forbid.
2. A sandboxed "Squad for Mac Store" built from the current app would keep the
   window, chat and phone/relay parts, and lose third-party engines, Computer
   Use, connectors run with npx/uvx/docker, the self-updater and the shared
   `~/.autohand` state. That is about 6 to 10 weeks of work, with a real chance
   of rejection under 2.5.2 anyway, because the agent runs code it writes.
3. The better fit is a remote edition: a Mac client that pairs to a computer
   running the direct-download Squad (or a Squad cloud computer), using the
   phone protocol that already exists (ADR-0211, 0282).
4. The cheapest version of that is the iOS app itself. Squad Mobile is SwiftUI
   for iPhone and iPad, so it can be offered on Apple silicon Macs from the
   existing App Store Connect record (6841718004) at no build cost. A Mac
   Catalyst target from the same project is the next step up. Both share the
   bundle ID `ai.autohand.squad.mobile`, and universal purchase follows.
5. Keep the notarized direct download (ADR-0173, ADR-0307) as the only place
   the full Squad ships. A Store listing for the Tauri app under
   `ai.autohand.squad` would need a separate record and could not share a
   purchase with the iOS app.

## How the evidence was gathered, and how far to trust it

- App Review Guidelines 2.4.5, 2.5.1 and 2.5.2 below are verbatim from
  https://developer.apple.com/app-store/review/guidelines/ (fetched today; the
  page reported "last updated October 16, 2026", which came from a summary,
  not verbatim text).
- The App Store Connect help text on adding platforms, and the 4.2.3 and
  4.2.7 quotes, came from a page fetch where the tool returned only a model
  summary of that part of the page. Treat those lines as close paraphrase and
  check them on the live page before quoting them to Apple.
- Developer Forums statements from Apple DTS in threads 789896, 749494,
  794253, 746478 and 807142 are verbatim from full thread fetches (a second
  pass, relayed after the first draft; see "Verbatim forum statements"
  below). Other forum lines (772649, 709333, 107593) and the Tauri notes are
  search-result excerpts and remain unverified.
- Apple's 2017 archive entitlement pages, the Tauri v2 App Store page and the
  Electron Mac App Store guide were read in full. Not read, so nothing here
  rests on them: the live App Sandbox documentation, the SMAppService page,
  the "Embedding a helper tool in a sandboxed app" page and anything on
  ScreenCaptureKit under the sandbox. Statements in this report about
  SMAppService login items and ScreenCaptureKit are unverified.

### Verbatim forum statements (Apple DTS)

- https://developer.apple.com/forums/thread/789896: "In general, App Sandbox
  blocks use of the Accessibility APIs." The same thread says CGEventTap
  (under Input Monitoring) and CGEvent posting do work in a sandboxed app.
- https://developer.apple.com/forums/thread/749494: "It is not possible to use
  the accessibility API from a sandboxed app." "This will not work even if the
  user manually grants it permission".
- https://developer.apple.com/forums/thread/794253: "We do not support the
  Accessibility APIs in sandboxed apps." Temporary exceptions "run counter to
  your goal of deploying to the App Store".
- https://forums.developer.apple.com/forums/thread/746478: a command-line tool
  run by a sandboxed app "inherits the app's sandbox"; there is "no way to get
  a dynamic sandbox extension that grants executable access".
- https://developer.apple.com/forums/thread/807142: "A sandboxed app can only
  run executables that are available to its static sandbox."

From the archive entitlement pages: a helper inherits the sandbox only when
signed with exactly `com.apple.security.app-sandbox` and
`com.apple.security.inherit`, and inherits only static rights; temporary
exception entitlements must be justified in App Store Connect. Tauri: "Your
app must include the App Sandbox capability". Electron's Mac App Store guide:
"Certain accessibility features may not work".

**Correction to the first draft:** it said event posting was blocked, citing
a developer's rejection report in thread 772649 (a search excerpt). DTS in
789896 says CGEvent posting works under the sandbox. Computer Use stays
blocked because it depends on the Accessibility API to read and target other
apps' windows, which DTS says is unsupported; posting events alone is not
Computer Use, and whether App Review accepts it is the unverified 772649
report.

## What Apple says

**Guideline 2.4.5, Mac App Store** (verbatim,
https://developer.apple.com/app-store/review/guidelines/#hardware-compatibility):

> (i) They must be appropriately sandboxed, and follow macOS File System
> Documentation. …
> (ii) They must be packaged and submitted using technologies provided in
> Xcode; no third-party installers allowed. They must also be self-contained,
> single app installation bundles and cannot install code or resources in
> shared locations.
> (iii) They may not auto-launch or have other code run automatically at
> startup or login without consent nor spawn processes that continue to run
> without consent after a user has quit the app. …
> (iv) They may not download or install standalone apps, kexts, additional
> code, or resources to add functionality or significantly change the app from
> what we see during the review process.
> (v) They may not request escalation to root privileges or use setuid
> attributes.
> (vi) They may not present a license screen at launch, require license keys,
> or implement their own copy protection.
> (vii) They must use the Mac App Store to distribute updates; other update
> mechanisms are not allowed.

**Guideline 2.5.2** (verbatim):

> Apps should be self-contained in their bundles, and may not read or write
> data outside the designated container area, nor may they download, install,
> or execute code which introduces or changes features or functionality of the
> app, including other apps.

**Guideline 4.2.3(i)** (summary of the live page): "Your app should work on
its own without requiring installation of another app to function."

**Guideline 4.2.7, Remote Desktop Clients** (summary): an app that mirrors
specific software "must only connect to a user-owned host device that is a
personal computer or dedicated game console owned by the user, and both the
host device and client must be connected on a local and LAN-based network",
and "Thin clients for cloud-based apps are not appropriate for the App Store."

**Accessibility under the sandbox.** Apple DTS, in
https://developer.apple.com/forums/thread/789896 and
https://developer.apple.com/forums/thread/749494: "In general, App Sandbox
blocks use of the Accessibility APIs", and it "will not work even if the user
manually grants it permission through Privacy & Security." An older answer:
"if you're trying to inspect or control other apps, that's not compatible with
sandboxing and thus can't be distributed via the Mac App Store." A developer
in https://developer.apple.com/forums/thread/772649 reports a rejection under
2.4.5 for posting CGEvents, "using Accessibility features for non-accessibility
purposes". (The 789896 and 749494 lines are confirmed verbatim above; the
772649 report is a search excerpt and unverified.)

**Running executables from a sandboxed app.** Apple DTS
(https://developer.apple.com/forums/thread/807142 and
https://forums.developer.apple.com/forums/thread/746478, search excerpts):

- "A sandboxed app can only run executables that are available to its static
  sandbox. While you can dynamically extend the sandbox to support file read
  and write, that doesn't work for the executable privilege."
- "There is no way for a sandboxed app to run a child process without a
  sandbox. That would be a clear sandbox escape."
- A child started with posix_spawn or NSTask "inherits the parent's static
  sandbox", and only the static rights: a folder the user picked later does
  not pass to it; "you must either pass the data to the helper or pass a
  bookmark to the child process."
- "App Review requires that all main executables have the
  com.apple.security.app-sandbox entitlement … any helper tool inside your app
  needs the com.apple.security.inherit entitlement."
- Apple's developer tools are xcrun trampolines, which fail with "xcrun:
  error: cannot be used within an App Sandbox." `/usr/bin/git` is one of them.

**Temporary exception entitlements.** Technical Q&A QA1888
(https://developer.apple.com/library/archive/qa/qa1888/_index.html): list
every entitlement "and provide detailed information justifying why they are
needed"; exceptions for Finder or System Events "will likely result in
rejection". Apple engineers on the forums
(https://developer.apple.com/forums/thread/709333,
https://developer.apple.com/forums/thread/107593, search excerpts): "App
Review takes a dim view of folks using temporary exception entitlements."

**Tauri on the Mac App Store** (https://v2.tauri.app/distribute/app-store/ and
the config reference, search excerpts): the app must include the App Sandbox
capability; sign with Apple Distribution, not Developer ID; embed a "Mac App
Store Connect" provisioning profile as `embedded.provisionprofile` through
`bundle > macOS > files`; build with a separate `tauri.appstore.conf.json`.
The config reference warns that `macOSPrivateApi` "prevents your application
from being accepted to the App Store"; from Tauri 2.12.1 the flag is a no-op
and transparency no longer needs it. Squad sets it to `true` and was built
with Tauri 2.11.5 (ADR-0307).

**Universal purchase** (summary of
https://developer.apple.com/help/app-store-connect/create-an-app-record/add-platforms):
a macOS version added to an existing iOS app "uses the same Apple ID (an app
identifier), SKU, and bundle ID as the iOS app"; builds come "from a separate
Xcode target" whose bundle ID matches the iOS one, with its own version
numbers. Mac Catalyst apps built with Xcode 11.4 or later can share the bundle
ID. Separate records cannot be merged: "remove all but one version from sale,
and add the other versions to the remaining app's record." The page does not
say outright that a non-Catalyst Mac app (Tauri, AppKit) may join an iOS
record; the wording covers "a macOS … app" generally. Ask Apple before
building on that.

## Squad, capability by capability

Status: **OK** works sandboxed as is or with routine changes; **Change**
possible with real work; **Blocked** not possible on the Store.

| Capability (where in the code) | Status | Why, and the workaround if any |
| --- | --- | --- |
| Tauri window, WebView, menu bar, notifications, deep link `squad://` | Change | Needs `com.apple.security.app-sandbox`, Apple Distribution signing and a provisioning profile. `macOSPrivateApi: true` must go: upgrade to Tauri 2.12.1+ for the transparent window, or drop transparency in the Store build. |
| Node bridge (`binaries/node`, `server.mjs`) | Change | A bundled helper signed with `app-sandbox` + `inherit` runs, and V8 JIT is allowed (`allow-jit`). It then lives under the app's sandbox: no reach outside the container or folders the user picked, and it cannot resolve the shell's security-scoped grants itself (only static rights inherit), so every folder grant must be passed to it as a bookmark and resolved natively. |
| Rust sidecars: daemon, analytics, `squad` | Change | Same helper pattern. Analytics needs explicit consent (5.1.1(ii)). Putting `squad` on the user's PATH is installing code in a shared location (2.4.5(ii)): drop it. |
| Daemon still running after the app quits | Change | 2.4.5(iii): stop it on quit, or ask first and register it with `SMAppService` as a login item (SMAppService under the sandbox is unverified; its page was not read). |
| Local ports 19821-19823 and 29323 | OK | `com.apple.security.network.server` and `.client`. Already in the plist, inert today because Squad is not sandboxed (ADR-0307). |
| State in `~/.autohand/squad`, shared with the CLI | Change, and the sharing is lost | The sandbox moves home to `~/Library/Containers/<bundle id>/Data`. Sharing with the CLI or the direct-download app would need `temporary-exception.files.home-relative-path.read-write` for `.autohand/`, which App Review rarely grants. A Store edition has its own state, its own sign-in and nothing in common with the CLI. |
| Work folders ("any folder") | Change | `files.user-selected.read-write` plus app-scoped security-scoped bookmarks (`files.bookmarks.app-scope`) for folders the person picks in an `NSOpenPanel`. The folder picker today runs `osascript`, which grants nothing to the sandbox; it must become the Tauri dialog plugin or native panel. The default `~/Documents/autohand-desktop/` would need a pick too. |
| git in a work folder | Change | `/usr/bin/git` is an xcrun shim and fails inside the sandbox. Bundle git (a signed git binary or libgit2/isomorphic-git) and give it bookmark-resolved paths. Credential helpers, SSH keys in `~/.ssh` and global git config are out of reach. |
| Vendored Autohand CLI as the engine | Change, high risk | The CLI runs in the bundled node, so it can start. Its bash tool runs inside the sandbox: only system executables in the static sandbox run, no Homebrew, no user toolchains, no `npm install -g`, no xcrun tools. Review risk under 2.5.2: an agent that writes and executes code "which introduces or changes features" is a judgement call for App Review. |
| Codex, Claude Code, Pi and other engines from PATH (`server/harness/*`) | Blocked | Executables outside the static sandbox cannot run, and the executable right cannot be granted later. Even if they ran they would be sandboxed away from `~/.codex`, `~/.claude` and their Keychain items. Also 2.5.2. |
| ACP agents and MCP connectors fetched with npx, uvx, docker (`server/acp/registry.mjs`, `server/connectors/registry.mjs`) | Blocked | Downloading and executing code to add functionality: 2.4.5(iv), 2.5.2. |
| Computer Use (Autohand Computer Use host, AX, CGEvent, screen capture) | Blocked | The sandbox blocks the Accessibility API even with the user's grant ("We do not support the Accessibility APIs in sandboxed apps", DTS, 794253). Posting CGEvents works sandboxed (789896), but one developer reports a 2.4.5 rejection for it (772649, unverified), and without AX there is no reading or targeting of other apps. Resolving the CLI-installed host in `~/Applications` and `~/.local/bin` (ADR-0162) needs reads outside the container, and requiring that install breaks 4.2.3(i). ScreenCaptureKit alone may be allowed (unverified), but screenshots without control are not Computer Use. |
| Voice helper (dictation, read aloud) | OK | Bundled helper with `inherit` and `device.audio-input`. Downloaded voice packs are data, not code; disclose their size before downloading (4.2.3(ii)). |
| iCloud helper (ADR-0255) | OK | CloudKit is a normal Store capability; it needs the provisioning profile the Store build needs anyway. |
| Self-updater (`server/automatic-updates.mjs`, `update_swap.rs`) | Blocked | 2.4.5(vii): updates only through the Store. Remove it from the Store build. |
| Open in Terminal, Move to Trash through `osascript` and Finder | Change | Apple events to Finder or System Events "will likely result in rejection" (QA1888). Use `NSWorkspace` to open Terminal and `FileManager.trashItem` for the trash. |
| `autohand computer install`, CLI install and recovery (ADR-0136, 0148) | Blocked | Writing `~/.local/bin` and `~/Applications` is installing code in shared locations (2.4.5(ii), (iv)). |
| Phone pairing, Autohand relay, tunnel, Telegram | OK | Outbound and local network only. |
| Account sign-in, connector OAuth in the browser | OK | If any paid feature is unlocked inside the Mac app, 3.1.1 requires in-app purchase; a sign-in screen is fine, a license key is not (2.4.5(vi)). |

## What a Store edition of the full app would have to drop or change

Drop: third-party engines, npx/uvx/docker agents and connectors, Computer Use,
the self-updater, the `squad` command on PATH, the CLI and Computer Use
installers, sharing state with the CLI and the direct download.

Change: sandbox entitlements and an `inherit` entitlement on every helper;
Apple Distribution signing, provisioning profile and installer package (a
separate `tauri.appstore.conf.json` and a separate signing table beside
ADR-0307's); Tauri upgrade or no private API; folder grants through
`NSOpenPanel` and security-scoped bookmarks passed down to the bridge; bundled
git; Apple-events-free Terminal and Trash; daemon lifetime tied to the app or
a consented login item; a Store build flag in the bridge that hides
everything dropped.

Effort, as an estimate from the size of those changes rather than anything
measured: 6 to 10 weeks for one engineer, most of it in folder grants through
the node bridge and the bundled git, plus a review cycle whose outcome is
uncertain under 2.5.2. What is left is a single-engine Autohand app that can
only touch folders it was handed, which is a different and weaker product
than the one on autohand.ai.

## The remote edition

The phone protocol already does what a Store app is allowed to do: an
encrypted client to the person's own Squad computer over the same Wi-Fi, the
Autohand relay, a tunnel or iCloud (ADR-0211, 0228, 0255, 0282). Everything
that runs code stays on the computer running the notarized Squad. A Mac client
of it needs only `network.client`, the Keychain and CloudKit.

Three ways to get one, cheapest first:

1. **The iPhone and iPad app on Apple silicon Macs.** Squad Mobile is SwiftUI
   with `TARGETED_DEVICE_FAMILY = "1,2"` and no Mac Catalyst setting. App
   Store Connect can make an iPad app available on Apple silicon Macs from the
   same record (Pricing and Availability). No new build, no new bundle ID, the
   purchase is the same one. Cost: test it on a Mac (camera for the QR scan,
   window resizing, keyboard), perhaps a day or two. Intel Macs get nothing.
2. **A Mac Catalyst target in squad-mobile.** Same bundle ID, so it is the
   documented universal purchase path for Catalyst. A proper Mac window,
   menus and Intel support. Pairing on a Mac needs a way in besides the camera
   (paste or type the offer, or iCloud, which ADR-0255 already routes). One to
   three weeks.
3. **A native macOS SwiftUI target in squad-mobile**, sharing the Swift
   packages. Best Mac feel; universal purchase is likely but not stated for
   non-Catalyst targets on the help page. Three to six weeks.

Review risks for any of these: 4.2.3(i), because the app does little until the
person has a Squad computer. It is the same posture as the iOS app, so the
iOS review outcome predicts it. Squad cloud computers (ADR-0282, Beta) would
answer it fully. 4.2.7 should not apply: the app sends commands to the
person's own service, it does not mirror a screen; but its rule (a) requires a
LAN connection for remote-desktop-like apps, so do not describe the relay as
remote desktop in the review notes.

## Universal purchase and App Store Connect

- **Universal purchase needs the iOS bundle ID** `ai.autohand.squad.mobile` on
  the Mac build. That rules it out for the Tauri app unless it is rebuilt
  under that ID, which would split it from the direct download's identity
  `ai.autohand.squad` (its TCC grants, deep links, state and the Computer Use
  attribution in ADR-0247).
- **Remote edition:** add macOS to the existing record 6841718004 (Add
  Platform, macOS), or for option 1 just enable Apple silicon Mac
  availability. No new bundle ID; the Mac version can carry its own version
  numbers. Mac screenshots and description are separate; other metadata
  carries over.
- **Full app on the Store (not recommended):** a new App Store Connect record,
  an explicit App ID `ai.autohand.squad` registered in the portal (the portal
  steps for ADR-0255 are still waiting, so check whether it exists), an Apple
  Distribution certificate, a Mac Installer Distribution certificate for the
  `.pkg`, and a Mac App Store provisioning profile. Separate purchase from
  iOS, and Apple will not merge the records later.

## Recommendation

1. Do not port the Tauri app to the Store. Keep the notarized direct download
   as the only full Squad.
2. Turn on Apple silicon Mac availability for Squad Mobile once the iOS app
   has passed review, and test it on a Mac. This puts Squad on the Mac App
   Store at almost no cost and proves demand.
3. If that version feels like an iPad app on a Mac, add a Mac Catalyst target
   to squad-mobile next, on the same record.
4. On every Store page, say that Squad on the Store controls a Squad computer,
   and link the direct download for the computer itself.

## What I would need from the owner

- Which edition you meant by "publish it there": the remote client (above) or
  the full app with the cuts listed.
- Where the iOS app stands in review (lane/testflight), since its outcome
  decides the 4.2.3 risk for the Mac.
- Approval to change Pricing and Availability on record 6841718004 when it is
  time; nothing was touched.
- Whether anything paid is unlocked inside Squad, because the Store would then
  require in-app purchase on the Mac too.
- If you still want the full app: approval for a new record, the App ID, and
  Apple Distribution plus Mac Installer Distribution certificates.
