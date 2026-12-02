# ADR-0319: Notarize the DMG itself, and call `squad serve` "server" too

Status: accepted, 2026-12-03. Related: ADR-0173 (public macOS releases need
notarization), ADR-0046 (release smoke keeps its evidence).

## Context

**DMGs.** The owner asked for Squad for Mac on Apple silicon and Intel to be
notarized. The release workflow already required it of the app: Tauri
submits `Autohand Squad.app` to Apple, staples it, and the mounted-DMG smoke
runs `xcrun stapler validate "$app"` and `spctl --type execute`. Nothing
looked at the disk image around it. Checked on 2 Dec 2026 against canary
`v0.1.26-canary.202612020543`, downloaded from GitHub:

| | Apple silicon | Intel |
| --- | --- | --- |
| app inside, `spctl -t exec` | `source=Notarized Developer ID` | `source=Notarized Developer ID` |
| DMG, `stapler validate` | (not checked) | "does not have a ticket stapled to it" |
| DMG, `spctl -t open --context context:primary-signature` | (not checked) | `source=Unnotarized Developer ID` |

Both DMGs are made by the same job and step, so the Apple silicon one is the
same. The DMG is signed with the Developer ID (Tauri signs it) but was never
submitted. A first download is quarantined and Gatekeeper judges the image
before the app; an unnotarized image needs an online check and, offline or on
stricter settings, warns.

**Server.** The owner asked that people can start Squad as a web server with
`squad server` or `autohand squad server`. `squad serve`, `serve-status` and
`serve-stop` already exist in the runtime launcher (`daemon/src/cli.rs`) and
every release publishes the launcher on its own for each platform. "server"
was not a name it knew. The Autohand Code CLI's `autohand squad` forwards only
`start status restart stop queue open config` to the launcher
(`src/commands/squad.ts` in autohandai/code-cli); any other word, `serve`
included, becomes "open the app".

## Decision

- `release.yml` gets a step, **Notarize and staple the macOS disk image**,
  between the Tauri build and `release:desktop`: it finds the one DMG in the
  Tauri bundle folder, submits it with `notarytool --wait` (the API key the
  signing preparation already wrote, or the Apple ID pair), prints Apple's log
  when the answer is not Accepted and fails the release, then staples,
  validates, and asks Gatekeeper with `--context context:primary-signature`.
  It runs before packaging because the stapled ticket changes the file, and
  the checksum must be of the published bytes. The mounted-DMG smoke now also
  validates the published installer's ticket. `check-release-workflows.mjs`
  asserts all of this, and the ordering.
- `serve`, `serve-status` and `serve-stop` get the visible aliases `server`,
  `server-status` and `server-stop`. The canonical names stay, so scripts,
  the release smoke and the Code CLI keep working.
- The Code CLI change (forward `serve`/`server`, mapping `server*` to `serve*`
  so older launchers work) is a separate pull request in autohandai/code-cli.

## Consequences

- Each Mac release job waits for a second notarization, typically a few
  minutes, at worst the 45-minute timeout. A slow or failing Apple service
  now fails the release where before it would have published an unnotarized
  DMG.
- The updater is unchanged: it downloads the app archive, not the DMG.
- Until the Code CLI pull request ships, `autohand squad server` still opens
  the app; the guide says so.
- The server keeps binding to 127.0.0.1 by default. Nothing here makes it a
  network service; a public bind is still an explicit `--host`, and the
  relay remains the way in from elsewhere.
- Not proven until a release runs: Apple accepting the DMG, and the stapled
  DMG passing Gatekeeper on both chips. The first canary after this change is
  the evidence; this record should be amended with it.

## Evidence from the first release (amended 2026-12-03)

Canary `v0.1.26-canary.202612022159` (Release run 46980276947) passed every
job with the new step. Both DMGs downloaded from GitHub and checked on the
Mac: `xcrun stapler validate` "The validate action worked!", and `spctl -a -t
open --context context:primary-signature` "accepted, source=Notarized
Developer ID", for `macos-arm64` (app `arm64`) and `macos-x64` (app
`x86_64`). The launcher in each lists `serve [alias: server]`,
`serve-status [alias: server-status]`, `serve-stop [alias: server-stop]`.
A released launcher without the aliases (the installed
`0.1.26-canary.202612020543`) answers `unrecognized subcommand
'server-status'` but accepts every option the Code CLI injects on
`serve-status`, which is why autohandai/code-cli#774 maps `server*` to
`serve*` instead of passing the word through.
