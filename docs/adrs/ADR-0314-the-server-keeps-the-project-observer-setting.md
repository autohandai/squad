# ADR-0314: The server keeps the project observer setting

Status: accepted, 2026-12-02. Branch lane/observer-setting, on top of
lane/hermetic-checks (the test uses its guard).

## Context

"Observe assigned projects" was kept twice: in each window's storage, where
anything but `false` read as on, and on the server. Every signed-in main
window PUT its own copy about 400 ms after loading and never read the
server's first. Quick chat did not.

`check:observer-setting:browser`, run on the unfixed page on 2 December,
failed at "opening a window with nothing stored leaves a saved off alone":
the server was set off, a fresh profile opened Settings, and the server said
on. Background reviews would resume, within their daily caps, against the
person's choice. lane-remote-offline noticed it as a check whose "off" would
not stay off; in a check that looked like a fixture problem.

## Decision

The server's value is the only one. A window publishes its members and
nothing else; the switch shows the server's value (disabled until it is
known), and only moving the switch sends a setting.

Moving the switch marks the setting as chosen (`observeChosen` in the state
file). An off an earlier version kept in a window is sent once and applies only
while nothing has been chosen, so it can't undo a later on. An earlier on is
dropped: it can't be told from the default. After a choice, a page from before
this change can't alter the setting either, though its members are still taken.
Files from before have no marker and load unchanged.

## Consequences

- `check:project-observer` loads a state file as the old module writes it (made
  by running that module, not copied from anyone's computer). It exits 1
  without the marker ("an older window's off applies while nothing was
  chosen") and 0 with it, including after a restart.
- Until someone first uses the switch, nothing is marked: an old window's off
  still applies, and an old page left open across the update can still turn it
  on. Someone whose off was already overwritten has to turn it off once more,
  unless a window still holds it.
- A script that PUTs the setting without `chosen` is ignored after a choice.
- The switch can't be used while the bridge doesn't answer. Before, it moved
  and the change was sent later.
- Another open window shows a change at its next poll, within 15 seconds.
- Not traced: the native iPhone app. Not covered by a test: two windows open
  at once, and a phone's browser.
- `verify-goals-browser.mjs` asserted the old PUT and was changed to match. Its
  app server started outside the guard; it now starts inside it. Its observer
  mode was already failing on the unfixed page (it waited for a sidebar the
  Settings page no longer has); with that corrected it exits 0. Its full mode
  went red at "avatarless member is painted as its drawn bird" (also on the
  unfixed page) and then at the quick composer's hint. Both expected markup
  the app no longer has (birds are pictures, ADR-0271; the composer was
  rebuilt, ADR-0258), and both are corrected. It is **still red** at "native
  badge mirrors positive Needs you count": the Dock badge and the sidebar agree
  (4 and 4), but the fixture expects at least 7. Whether 4 is right is a
  product question this change doesn't touch, so it is left as known red;
  nothing after it has run. No workflow runs either mode.
- "Enabled" and "apply automatically" for self-improvement are still kept per
  window; they are not the observer's.
