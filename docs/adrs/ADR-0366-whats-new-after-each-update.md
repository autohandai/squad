# ADR-0366: Squad says what's new, once, after each update

Date: 2026-12-28. Status: accepted. Builds on ADR-0168.

## Context

The owner asked for the built-in announcements to show what's new in the
latest version every time Squad has been updated. The announcement dialog
existed, but it only showed what someone published in the website admin. After
an update nothing appeared; **What's new** in the account menu opened the whole
changelog, 45 bullets for 0.1.29.

## Decision

- **The words ship with the app.** Each version's changelog section starts
  with `### Highlights`, up to five bullets, `**What it is.** What you can do.`
  The installed app already carries the changelog, so this works offline and
  needs no one to publish. GitHub's release notes show the same words.
- **One more item in the same feed.** It opens in the announcement dialog
  under the same rules: an idle, visible window, no other dialog, no member at
  work. Until it is read, the From Autohand line offers it.
- **Once per version, per Squad on this computer.** `whats-new.json` keeps the
  last version seen. A new install records its version and says nothing. A
  Squad that was there before this feature is greeted by its first version.
- **Not for nightlies, going back a version, or a checkout.** A nightly would
  ask every day. A checkout has no `APP_INFO.json`.
- **CI asks for highlights.** `check:release` fails a version after
  0.1.29 without them, before it can be tagged. If one still ships without,
  the first five changes are shown.

## Evidence

`check-announcements.mjs` covers the parser, version order, a new install, an
older Squad, no network, and that dismissing survives a restart and sends
nothing. `announcements.spec.mjs` runs the bridge with an installed build's
information and sees the dialog open by itself once, at desktop and phone size.

## Consequences

- Updating from 0.1.29 is the first time anyone sees it; 0.1.29 itself has no
  such dialog.
- Someone who skips versions sees the newest one's highlights. The rest are
  behind **See every change**.
- With members always at work the dialog waits, and only the line shows.
- It shows once per computer and signed-in Squad, unlike published
  announcements, which are dismissed for the account everywhere.
- The highlights are English, like the changelog.
