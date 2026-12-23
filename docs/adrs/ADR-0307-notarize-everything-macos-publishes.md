# ADR-0307: Notarize everything a macOS release publishes

Status: accepted, 2026-12-01. Extends ADR-0173 (public macOS releases require
signing and notarization) and ADR-0248 (the release team on every nested
host), and replaces ADR-0248's "the portable archive is signed, not
notarized". Check: `scripts/check-macos-notarization.mjs`
(`bun run check:macos-notarization`, part of `check:apple-signing`).

## Context and evidence

The owner asked for Squad's macOS app to be notarized always, as Autohand Code
Desktop is. Measured on 1 December 2026, before changing anything, on the
arm64 downloads of v0.1.26 and canary 202611280312 (nothing was launched):

- **The app was already right.** `Autohand Squad.app` in both disk images and
  in /Applications: Developer ID (J59GX2DRN2), hardened runtime, secure
  timestamp, `codesign --verify --deep --strict` exit 0, spctl `accepted,
  source=Notarized Developer ID`, `stapler validate` worked. Every Mach-O in
  it carries the team, the runtime and a timestamp. The canary's desktop job
  (140847357479) logged notarytool `Accepted` and no ad-hoc fallback.
- **The disk image was not.** Signed with Developer ID, but spctl
  `rejected, source=Unnotarized Developer ID` and `does not have a ticket
  stapled to it`. Tauri notarizes the app and then builds the disk image
  around it; nothing submitted the image, and the smoke test checked only the
  app inside.
- **The loose commands were not signed.** `squad`, the daemon, analytics, tray
  and ui of v0.1.26 (the canary's `squad` and daemon were checked too):
  `adhoc,linker-signed`, no Team ID, spctl `rejected`. The v0.1.26 portable
  archive holds the same five. ADR-0248 had signed only the Computer Use host
  beside them.
- **One entitlements file covered every executable under Contents/MacOS** and
  the bundled CLI: JIT, executable memory, library validation off, microphone,
  and three keys (`network.*`, `files.user-selected`) that mean something only
  inside the App Sandbox, which Squad does not use.
- **The notary key id, issuer and key path were in `GITHUB_ENV`**, so every
  later step had them, and the signing keychain was unlocked while crates
  compiled and while the smoke test ran what had been built.

Autohand Code Desktop submits the app and the disk image with the App Store
Connect API key, staples both, and stops publication when a secret is missing
(`scripts/lib/mac-dmg-finalize.ts`). All six Apple secrets it needs exist in
this repository under Squad's names, so nothing new has to be set.

The wrong first assumption was that Squad did not notarize. It notarized the
app and stopped one wrapper short.

## Decision

1. **Squad signs its own app.** `tauri bundle --bundles app,dmg --no-sign`
   only lays the bundles out. `scripts/notarize-macos.mjs desktop` then signs
   inside out, notarizes and staples the app, puts the stapled app back in the
   disk image (converted to a writable image, so the icon and layout Tauri
   made stay), and signs, notarizes and staples the image. Checksums and the
   manifest are written after that. The updater mounts this image and copies
   its app, so it installs the stapled one.
2. **A table decides every executable** (`scripts/lib/macos-release-policy.mjs`):
   its path, its identifier, its entitlements. Mach-O files are found by their
   bytes. One that is not in the table stops the release, rather than shipping
   with whatever signature it had. Code under `Contents/Resources` is signed
   when staged, because its `BUILD_INFO.json` records those bytes; the signer
   refuses it unless it already carries the release identity.
3. **Entitlements per executable** (`src-tauri/signing/`):

   | Executable | Entitlements | Why |
   | --- | --- | --- |
   | app shell, daemon, `squad` | microphone | macOS can hold any of them responsible for the voice helper's request, depending on which is still running |
   | node | JIT, executable memory, library validation off, microphone | V8; library validation stays off because it was not shown to be unneeded; starts the voice helper |
   | Autohand CLI | JIT, executable memory, library validation off | as the CLI's own release signs it |
   | voice helper | JIT, microphone | unchanged |
   | analytics, loose commands, Computer Use | none | Rust or upstream code that needs no exception |

   **disable-library-validation** goes from the shell, daemon, analytics and
   `squad`, and stays on node and the CLI. Evidence: the five executables link
   only system libraries (`otool -L`); the running 0.1.26 shell mapped 57 files
   and none was a non-Apple library (`lsof -d txt`, one Mac, one moment); no
   Rust source in `src-tauri` or `daemon` calls dlopen, and the two crates that
   can (`dlopen2` through tao, `libloading` through libappindicator and
   webview2) are used on Linux and Windows. Nothing in the bridge loads the
   bundled `cua_driver_node_runtime.node`. ADR-0305 needs this: the shell holds
   the window's key, and with library validation on, only Apple's and this
   team's libraries load into it. No executable in the bundle carries
   `allow-dyld-environment-variables` or `get-task-allow` (read from every
   Mach-O of the v0.1.26 and canary arm64 apps), and the gate refuses both.
   `src-tauri/entitlements.plist` stays for local builds, which Tauri signs.
   Each key of the old shared plist:

   | Key | What it allows under the hardened runtime | Now on |
   | --- | --- | --- |
   | allow-jit | JIT memory through MAP_JIT | node, CLI, voice helper |
   | allow-unsigned-executable-memory | writable executable memory without MAP_JIT | node, CLI |
   | disable-library-validation | libraries signed by anyone | node, CLI |
   | audio-input | asking for the microphone | shell, daemon, `squad`, node, voice helper |
   | network.client, network.server, files.user-selected | nothing outside the App Sandbox; no entitlements file of ours turns it on | none |

   Never in that plist, so not dropped here: apple-events, camera, contacts,
   calendars, location, photos. A search of the Rust, Swift and bridge source
   found no use of the last five, and the Computer Use files have shipped with
   no entitlements. **Apple events are used**: Open in Terminal runs `osascript`
   to tell Terminal, and Move to Trash asks Finder if `/usr/bin/trash` fails.
   The released app has neither the apple-events entitlement nor
   `NSAppleEventsUsageDescription`, so macOS may refuse those in a release. That
   predates this change, was not tested, and is left for its own decision. The
   folder picker and notifications also use `osascript` but address no other app.

4. **Loose commands are signed when packaged**, with an explicit identifier,
   and the unpacked archive and the five commands are submitted together.
   Neither a bare executable nor a `.tar.gz` can hold a ticket, so the gate
   asks Apple for it (`codesign --check-notarization -R=notarized`).
5. **A gate checks the exact files** (`scripts/verify-macos-release.mjs`):
   deep strict verification, the table, Gatekeeper's answer and the stapled
   ticket. Gatekeeper's source line must read `Notarized Developer ID` with no
   override, so a runner with Gatekeeper off cannot pass. It writes a trust
   record with each file's SHA-256. The publish job refuses any macOS file
   that no record names, or whose bytes changed since, and a missing record.
   There is no flag to accept less.
6. **Secrets are narrower.** The Developer ID is imported after crates and
   Swift packages are compiled, and removed (an `always()` step) before the
   smoke test. Notary credentials reach only the import step, which tests
   them, and the notarizing step; the key file lives for one call.
7. **Canaries are the same workflow.** `nightly.yml` dispatches `release.yml`,
   so nothing differs. Pull requests run `ci.yml`, which has no Apple secret,
   builds ad-hoc and publishes nothing.
8. Windows and Linux jobs are unchanged. No branch has a Dockerfile or compose
   file and no workflow builds an image; the only Docker text for our own code
   is an example for the relay in `relay/README.md`, which nothing here touches.

The bundle and sidecar identifiers are what they were: `ai.autohand.squad`,
`squad`, `autohand-squad-daemon`, `autohand-squad-analytics`, `node`.

## Evidence

- `check-macos-notarization.mjs` exit 0 on macOS: each credential removed in
  turn refuses before any tool runs; every notary answer but Accepted throws,
  prints Apple's log and not the key; unstapled, unaccepted, wrong-team,
  untimestamped, unhardened, over-entitled, misidentified, undecided, missing,
  tampered and unrecorded files are refused; signing order, entitlements and
  the disk image rebuild run on real ad-hoc fixtures. Eight deliberate
  mutations of the scripts and workflows each made it fail.
- The gate on the published canary image refuses it: not accepted, no ticket,
  and the broad entitlements. `codesign --check-notarization -R=notarized`
  gave 0 for the installed `squad`, node and CLI and 3 for the published loose
  `squad`.
- Full-size rehearsal with the real Tauri 2.11.5, ad-hoc: `tauri bundle
  --no-sign`, sign, replace the app in the 278 MB image (23 s). The image's app
  was identical to the signed one and verified deep strict; the gate then
  refused it for being ad-hoc and unstapled (and for the old CLI's
  entitlements, since the runtime came from the published build).
- Node and the CLI run JIT code under the new plists with the hardened
  runtime; node with only the microphone entitlement dies (exit 133).

## Consequences

- **Only a real run proves:**
  1. Apple accepts the app, the disk image and (second commit) the commands and
     portable archive, on arm64 and x64, within the job limits.
  2. Compiling before staging and importing the certificate works on clean
     arm64 and Intel runners, and `tauri bundle` finds what it compiled.
  3. `codesign` signs with the imported identity and gets timestamps; nothing
     asks for the keychain, and nothing later needs it after it is deleted.
  4. Stapling works on both runners, and the gate accepts the real files: every
     local run of it ended in a refusal or used scripted answers.
  5. The publish job accepts the real trust records and release names.
  6. The app starts and works without the dropped entitlements, one by one:
     shell, daemon, analytics and `squad` without allow-jit,
     allow-unsigned-executable-memory and disable-library-validation;
     analytics and the CLI without audio-input; everything without
     network.client, network.server and files.user-selected.
  7. A 0.1.26 install updates to it and reopens.
  On the first canary: open the app, dictate with the window open and again
  after quitting and reopening it, run Computer Use, one npm connector, Open in
  Terminal, the folder picker and Move to Trash, and install the update.
- **Releases take longer and can fail on Apple's side**: three submissions per
  architecture instead of one. Job limits were raised for macOS only. Stapling
  is retried; nothing is resubmitted. Autohand Code Desktop blocks QUIC on its
  Intel runner because ticket downloads dropped there. Squad's Intel jobs have
  not shown that, so it was not copied; see `docs/release.md` if it appears.
- **A new native file in the app stops the release** until someone adds it to
  the table. That is the point, and it will surprise someone.
- **Loose commands now have a Team ID.** ADR-0305's daemon chooses its rule
  from its own Team ID, so a portable daemon would have begun enforcing owner
  keys with no bundle seal to check. That lane is making the daemon refuse keys
  outside a sealed app bundle, whatever it is signed with. Loose signing is a
  separate commit and lands after that.
- **Loose commands and the portable archive need a network check on first
  run** when downloaded with a browser: they cannot hold a ticket.
- **Loose identifiers change** from the linker's `autohand_squad_daemon` to
  `autohand-squad-daemon` (and analytics, tray, ui). A search of the source
  found nothing that names the old ones, no launch agent, and an updater that
  checks only `ai.autohand.squad` and the Team ID. A privacy grant a person gave
  an ad-hoc copy follows that copy's code hash, which already changed with every
  release, so it may be asked for again. The app's identifiers do not change.
- **Apple ID credentials still work** as the alternative to the API key, and
  pass the app-specific password on notarytool's command line.
- **A hidden `.fseventsd` folder** is left in the image by mounting it
  writable. Harmless; not removed.
- **Local builds are unchanged**: ad-hoc, broad entitlements, no notarization.

## Include the Share extension in 0.1.28

The merged release inventory predated the Share extension. Its executable
would be rejected as unknown, while omitting the extension could pass the
old inventory. Require `Contents/PlugIns/Squad Share.appex/Contents/MacOS/Squad Share`,
its own signing identifier, the release team and the extension entitlements
in the nested verification. A package without sharing now fails verification.

`node scripts/check-macos-notarization.mjs` exercises the expected inventory
and rejects a missing extension and missing sandbox entitlement. These are
local verification fixtures. The signed download still needs the release
workflow's Apple submission, ticket and artifact checks.

## Retry a missing timestamp or interrupted image conversion

In [release 49204280041](https://github.com/autohandai/squad/actions/runs/49204280041),
the Intel job stopped while signing Squad Share because a timestamp was
expected but missing. Apple accepted the arm64 app archive before
`hdiutil convert` reported an internal error. The output did not identify
which conversion failed or prove that another attempt would succeed.

Retry secure signing after that timestamp error and retry image conversion
on an internal error or busy resource. Wait two then four seconds. Clear a
partial scratch image before each retry and name the format in the final
error. Preserve the original download until the replacement is complete.
Leave all signature, notarization, staple and Gatekeeper checks in place.
A persistent failure costs extra runner time and still stops publication.

`bun run check:release` exercises missing timestamps, permanent failures and
strict verification. `bun run check:apple-signing` injects failures at both
conversion steps, verifies that the original survives failure and exercises
a local disk image on macOS. Only release CI can prove the Apple submission.

## Correction, 23 December 2026: the image was damaged, not busy

The section above treated the conversion failure as an interruption. It was
not. [Release 49707861637](https://github.com/autohandai/squad/actions/runs/49707861637)
failed all three attempts, so the step was reproduced on GitHub's runners
(macOS 26.7.3) with the published 0.1.27 canary image:

- Converting failed every time after the swap, also 45 seconds later, on a
  plain copy of the file and with other formats. Retrying could not work.
- `hdiutil resize` to 1,200 MB, about twice the size, was the cause. `fsck_hfs`
  reported "Invalid number of allocation blocks" straight after it, before any
  app was replaced. hdiutil calls that "internal error" when it packs it.
- The same swap without a resize left a healthy volume that converted (16 s on
  arm64). The image has 49 MB free, and the old app's space is reused.
- An image that was resized but not swapped still converted, so a successful
  conversion does not prove the volume is sound.

So the image is no longer resized, and `fsck_hfs` must pass before it is
packed. A damaged volume stops the release and is named in the log.
Rebuilding from a folder also worked but took 51 s on arm64 and 108 s on Intel.
**Given up:** an app that outgrows the free space stops the release at `ditto`,
with "No space left". Tauri would then need to be told to leave more room.

Removing the resize was not enough on Intel, which only a run of the real
function there showed: 2 of 3 rebuilds stopped at "did not detach". The first
detach unmounts the volume, then waits 120 seconds for DiskArbitration and
fails. The mount point is gone by then, and every retry named the mount point,
so all of them failed with "No such file or directory" while the image stayed
attached. Detaching now names the device and forces the second try. With that,
6 of 6 Intel rebuilds of the published image passed; 5 of them hit the timeout
and a forced detach released the drive in 6 to 30 seconds. All 6 on arm64
passed before this change, without a timeout. Why DiskArbitration stalls there
is not known. A stalled rebuild costs about two extra minutes.

The missing timestamp has no proven cause. Both failures were on Intel, on
Squad Share, about 20 seconds per attempt. On 23 December Apple's server
answered 150 of 150 direct requests in under a second from both runner types,
and `codesign --timestamp` with a throwaway certificate succeeded 100 of 100
times. Signing now makes seven attempts with 195 seconds of waiting between
them instead of three with six, and the disk image's own signature, which had
no retry, does the same. A longer outage still stops publication.
