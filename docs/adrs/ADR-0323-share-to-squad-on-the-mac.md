# ADR-0323: Share to Squad on the Mac

Status: proposed on `lane/mac-share`, 4 Dec 2026, for the lead's review.
Related: squad-mobile ADR-0036 (the iPhone share extension this mirrors),
ADR-0248 and ADR-0255 (nested code signed before the outer app), ADR-0319
(notarized DMGs).

## Intent

What the person asked for: in Safari, Finder, Mail or any Mac app with a
Share menu, choose **Squad**, pick a member or a group chat, add a note and
Send, the way Squad for iPhone's share extension works. And for selected
text, links or files in any app, a right-click **Services › Send to Squad
member** item.

Done, from their side: the link, text or file shows up in that member's chat
(or the group's) in Squad as one message, the member answers it as it would
anything typed in the app, and nothing about their account is copied into
another process. If Squad isn't open, or nobody is signed in, the sheet says
so in a sentence and offers to open Squad.

How it is proved: `swift test` for the extension's logic, a bridge check for
the endpoints, and the real extension run from a development container app
against a bridge started from this worktree (its own port and state
directory, an offline fixture engine), with the message read back from that
bridge's member queue and group chat. Packaging is proved by building the app
bundle and verifying the nested extension's signature and entitlements.

## Context

What was looked at before deciding:

- **How the webview reaches the bridge.** It loads the broker's loopback
  origin (`http://127.0.0.1:19821` installed). The broker
  (`server/ownership/broker.mjs`) lets a local request through with no
  account credential, but every `/api/*` call outside a small public set must
  carry `x-squad-context: <generation>`, read from the public
  `GET /api/ownership/context`. The first version of the bridge check sent no
  header and was refused with "This request belongs to an expired ownership
  context." The generation is not a secret or an account token; it stops a
  request made for one signed-in Squad landing in another. The MCP client
  (`server/control-plane/runtime.mjs`) does the same.
- **Where the port is.** The launcher writes `~/.autohand/squad/web-server.json`
  (`{host, port, url, pid, …}`) on every start (`daemon/src/state.rs`). The
  installed one read `"port": 19821`.
- **The send path.** The phone host's adapter (`server/mobile/adapter.mjs`)
  already turns `message` into a durable queue item with a client request id
  (`mobile_<device>_<request>`), refuses members on another computer and
  members with no workspace, and turns `group.message` into the desktop's
  responder rules (mentions, @here, Auto pick).
- **The list.** Reusing the phone's `snapshot` for the chooser took 3.9 s
  warm and 5.4 to 6.7 s cold for two members (`scripts/check-mac-share.mjs`, first
  version), because it asks every member's engine and model routing. A share
  sheet waits on that list.

## Decision

1. **Two bridge endpoints** in `server/routes/share.route.mjs`:
   `GET /api/share/targets` (members and group chats, newest activity first
   then by name, as the iPhone orders them) and
   `POST /api/share {kind, id, text, requestId}`. Sending calls the phone
   adapter's `message` / `group.message` with device `mac-share`, so a share
   is the same message a phone sends. The route keeps the last 200 receipts
   by request id: Send retried after a lost answer returns the first receipt
   instead of posting twice (the member queue already dedupes; a group post
   does not), and the same id with other text is refused (409). The list is
   read directly (roster, channels, remote members, each member's last turn),
   not through `snapshot`: 34 ms warm, 75 ms cold, same check.
2. **A native share extension, `Squad Share.appex`**
   (`<app id>.share`, so `ai.autohand.squad.share`,
   `com.apple.share-services`), in `Contents/PlugIns`. SwiftUI in an
   `NSViewController`, macOS 13+. It activates for one web link, text, or up
   to ten files. The sheet: title, what is shared, a note, To (members with
   their birds or pictures, groups with a quiet symbol), Cancel and Send.
   Logic that can be tested without a share sheet (what was shared, the
   message, the bridge, the compose state) is the `SquadShareCore` package in
   `native/share-extension`.
3. **No stored token, no App Group.** The extension is sandboxed with
   `network.client` and one read-only exception,
   `/.autohand/squad/web-server.json`, to learn the port; it falls back to
   19821 and only ever uses http on loopback. Each call reads the ownership
   context and sends its generation. It writes nothing.
4. **The message** is the iPhone's: the note, then the text, then the link,
   each its own paragraph; text that repeats the link is dropped and text
   that is only a link is sent as the link. Files, new on the Mac, are sent
   as their paths, one per line: the members run on this Mac and can open
   them.
5. **Services › Send to Squad member** is declared in the app's Info.plist
   (`NSServices`, message `sendToSquad`, text, URLs and file URLs) and
   handled in the Tauri shell (`src-tauri/src/share_services.rs`). The
   handler reads the service pasteboard and performs Squad's own share
   service (`NSSharingService` titled "Squad") with those items, so the
   Services item and the Share menu are one sheet and one send path. With no
   window of its own, macOS shows the extension as a centred panel.
6. **Packaging.** `scripts/build-share-extension.mjs` compiles
   `SquadShareCore` as a static library and links the extension against it
   with `NSExtensionMain` as the entry point (no Xcode project), writes its
   Info.plist, copies the app icon and signs it (sandbox entitlements,
   hardened runtime, timestamp with a real identity) with the identity
   `releaseSigningIdentity` resolves, the one `prepare-apple-signing.mjs`
   exports. `desktop:stage` builds it on macOS; `tauri.conf.json` copies
   `plugins/Squad Share.appex` to `Contents/PlugIns` before Tauri signs the
   app around it. `scripts/verify-share-extension.mjs` checks the built app:
   bundle id, extension point, no development bridge URL, sandbox and
   network entitlements still present, hardened runtime, and with `--team`
   the release team, Developer ID and timestamp. `build-native-shell.mjs`
   runs it after every local build; the release DMG smoke runs it with the
   release team before trusting the stapled app;
   `check-release-workflows.mjs` asserts all of that.
7. **A development harness**, `scripts/share-extension-dev.mjs`: a small
   container app, `Squad Share Dev.app` (`ai.autohand.squad.devshare`), whose
   extension (`….devshare.share`) has a bridge URL baked in, registered with
   `pluginkit -a`. Its executable performs the share like Safari does.
   `--auto-send <kind:id> --note …` makes the sheet choose the chat, type the
   note and press Send, honoured only when a bridge URL is baked in, which
   `build-share-extension.mjs` refuses for any real signing identity.

## Consequences

- **Squad has to be open.** The extension doesn't queue: a share made while
  Squad is closed says so, offers Open Squad, and lists the chats once Squad
  answers (it tries for about 30 s). An offline outbox, as the phone's
  ADR-0041 has, was left out.
- **Files go as paths, not copies.** A member reads the file where it is; a
  file later moved or deleted is gone for the member, and a member whose
  permissions keep it inside its workspace may have to ask before reading
  it. Uploading through `/api/attachments` was not done. Images that are
  data with no file (a picture dragged from a web page) don't activate
  Squad.
- **Share suggestions** (people in the share sheet's top row) are not
  donated on the Mac. The iPhone does it; on the Mac it was left out.
- **The temporary-exception entitlement** is fine for Developer ID
  distribution but App Review would question it. A Mac App Store build
  (another lane) would need the port another way, for example the default
  port only or an App Group written by the app.
- **The Services handler is unproven at run time.** The code compiles and
  its tests (Info.plist declares what the handler provides; the title it
  looks for is the one the build gives the extension) pass, and the same
  windowless `NSSharingService` perform was run from the harness and sent
  to the group. Launching the built `Autohand Squad.app` here would have
  meant a second copy of `ai.autohand.squad` next to the installed one (the
  owner keeps exactly one) and the installed bridge, so it was not run.
  First check on a release candidate: select text in TextEdit, Services ›
  Send to Squad member.
- **The sheet in a real app was driven only by the auto-send hook**, not by
  clicks: the Mac's screen was locked during the run, and macOS hides every
  window from accessibility and sends input to the lock screen then. Clicks
  in Safari or Finder are untested.
- **Release signing is unproven locally.** The extension is signed ad-hoc
  here; it needs the Developer ID identity, its timestamp and notarization
  on CI, where the new DMG-smoke line checks it. No new secret, profile,
  App ID registration or capability is needed: a Developer ID app extension
  with only sandbox entitlements needs no provisioning profile.
- The route holds receipts in memory: a bridge restart between a send and
  its retry posts a group message twice (a member's queue still dedupes).
- Every app build compiles about 1 MB of extension (arm64 or x86_64, the
  runner's own architecture) and adds a few seconds to `desktop:stage`.

## What was learnt

- **"Local requests need no auth" was wrong.** The first check assumed the
  broker passes any loopback request without an Origin; it does, but not
  without the context generation. The extension reads it like the MCP
  client does.
- **Reusing the phone snapshot was the wrong list.** It is complete for the
  phone, and two orders of magnitude too slow for a sheet.
- **Release proc-macros failed to load on this Mac (macOS 27.2).** The
  first `tauri build` in this worktree failed with "can't find crate for
  `phf_macros`"; `cargo build` showed the cause, `dlopen … mis-aligned
  LINKEDIT string pool` on the proc-macro dylibs, which `[profile.release]
  strip = true` strips. Building with
  `CARGO_PROFILE_RELEASE_BUILD_OVERRIDE_STRIP=false` (proc-macros only; the
  app is still stripped) worked. CI runs macOS 26 and was not changed.

## Evidence

All on 4 Dec 2026, this branch, Apple silicon, macOS 27.2.1.

- `swift test` in `native/share-extension`: 15 tests in 4 suites passed
  (content and message rules, bridge locator, faces, the composer against a
  scripted bridge: context generation sent and no `authorization` header,
  request id reused on retry and new for other text, closed/signed-out
  states, remote members not sendable, too long).
- `node scripts/check-mac-share.mjs` against a real owner-bound bridge with
  the fixture engine: targets listed in 75 ms cold, 34 ms warm (first
  version, through `snapshot`: 5.4 to 6.7 s and 3.9 s); member send, retry receipt,
  409 on changed text, group send routed by mention, refusals, and the
  same-origin guard (403 with a foreign Origin).
- `cargo test --bin autohand-squad share_services`: 2 passed.
  `bun run check:mobile`, `check:bridge-imports` and
  `node scripts/check-release-workflows.mjs` pass.
- Development app against a bridge from this worktree
  (`http://127.0.0.1:58126`, its own temporary state directory):
  `pluginkit -m -v -i ai.autohand.squad.devshare.share` listed the extension
  enabled (`+`); `NSSharingService.sharingServices(forItems:)` for a URL
  offered `… Notes, Squad, Freeform …`. Shares, each exiting "shared":
  - Safari-like URL + title to Eva with a note → Eva's queue item
    `'Read this before the review\n\nThe launch spec\n\nhttps://example.com/spec'`,
    `clientRequestId mobile_mac-share_c947eb00-…`, status done, and the
    fixture's reply in her transcript.
  - Windowless (the Services path) text to the group with "@Noah can you
    check this" → group message with `targetMemberIds ['fixture-noah']`
    and Noah's reply.
  - A file (Finder-like) to Noah → `'Check the readme\n\n/Users/…/README.md'`.
  - Bridge on a closed port → "Squad isn't open on this Mac. Open Squad,
    then try again." with Open Squad.
  Screenshots: `/tmp/squad-evidence/mac-share/` (`01-compose-loaded.png`
  the list with birds, `03-03.png` Eva chosen with the note,
  `04-03.png` the windowless panel, `05-closed-04.png` Squad closed).
- `node scripts/build-native-shell.mjs --bundles app` (ad-hoc): the app
  verifies with `codesign --verify --deep --strict`; the nested extension
  keeps `app-sandbox`, `network.client` and the read-only exception after
  Tauri's signing; `verify-share-extension.mjs` printed "OK … sandboxed,
  ad-hoc (local) and carries the hardened runtime"; the app's Info.plist
  carries `NSServices` "Send to Squad member" / `sendToSquad`; the extension
  is 1.0 MB, arm64.
