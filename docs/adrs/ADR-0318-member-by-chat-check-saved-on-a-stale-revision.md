# ADR-0318: The member-by-chat browser check failed because its own save was dropped as stale

Status: accepted, 2026-12-02. Related: ADR-0291 (engine, model and effort
from the phone), ADR-0299 (header engine menu).

## Context

`AUTOHAND_REQUIRE_BROWSER=1 node scripts/check-member-by-chat-browser.mjs`
failed at "the reply shows the confirm line and the questions" in roughly
half the runs on this Mac, and twice in a row on the GitHub release runner
(there at the earlier "quiet profile line" wait). In failing runs the rename
to Alex was applied and the profile note showed, but the fake engine's text
never appeared, even after 30 s.

First diagnosis, wrong: commit 40c0aee (ADR-0291) added `harness` to
`MEMBER_PROFILE_FIELDS`, so a profile action's revision bump would copy the
bridge's harness into the page mid-reply and discard the reply. Evidence
against it: the reply was never discarded. The page text dump of a failing
run showed a complete, different reply ("I'm Alex, your GTM Leader. Squad has
saved the change." plus three questions, "fallback via Codex", header
"Codex · fallback", "Work details 2 tools · 28 sec"). The real Codex CLI on
this Mac answered, not the fixture Claude. The reply text was not lost; it
was written by another engine.

Second diagnosis, also wrong: a message sent before the page's first bridge
snapshot carries the page's older copy of the member (engine included). In
one failing run the page's stored harness was `autohand` at send time. I added
a wait for that snapshot to `sendChat`. It did not help: 9 of 12 passes with
it, and the next instrumented runs showed why.

Measured cause (instrumented copy of the check, 14 runs, 5 passes; every
failure printed the same line): the bridge's own copy of the member had
`harness.id = "autohand"` at `profileRevision` 3, the page's copy was also at
revision 3, and the page's only write was the chat request. So the check's
`PUT /api/members/<id>/channel-access` (harness set to the fake Claude) had
been accepted with status 200 and then not applied. `setAccess`
(server/agent-channel-actions.mjs, the `mergeMemberProfile(copyMember(incoming), previous?.agent)` line) lets the
bridge's copy win whenever its revision is higher than the revision on the
incoming copy. The check built its body from the page's stored `created`
member, which can be a revision behind because provisioning writes land after
the member appears. With `harness` in `MEMBER_PROFILE_FIELDS` (40c0aee), a
stale save now loses its harness; before, harness was outside the revisioned
fields and a stale save still kept it. That is why failures began at
ef8291a and not before. Autohand Code is not usable in the fixture (no
sign-in), so the router fell back to the real Codex on machines that have it,
and answered slowly with other words. On the runner the same fallback timed
out before the profile line.

## Decision

Fix the check, not the app. It now reads the bridge's current copy of the
member, builds the save on that revision, and asserts that the bridge kept the
fake engine before it types. The 30 s wait for the reply text that I tried
was removed: no render delay exists, so it would only have hidden a wrong
engine.

Evidence: with the new check, 12 of 12 passes on the unchanged app source
(rebuilt dist, wait-for-snapshot change reverted), and 12 of 12 earlier with
the wait-for-snapshot change present. Before: 5 of 14 and 9 of 12.
`check-member-by-chat`, `check-member-profiles`,
`check-agent-channel-actions`, `check-model-routing` and
`check-leader-management` pass.

## Consequences

- The product behaviour is unchanged and still has the weakness behind the
  failure: a save built on an older revision is answered 200 and silently
  drops the changes the bridge has since overtaken (the stale-save note).
  Any caller that edits a member from a copy more than one revision behind,
  the page included, can lose an engine change this way. Returning 409 for a
  stale unchecked save was not done here: several page writers send no
  expected revision, so it needs its own change and decision.
- The rule 40c0aee relies on (bridge copy wins on higher revision) is now
  also what hides harness edits from stale writers; ADR-0291 should say so
  when that follow-up is made.
- The idea that a send can carry a stale engine before the first snapshot was
  not shown to matter and was not shipped.
- The check still depends on the machine not having a working default engine
  to notice a wrong engine; it now asserts the saved engine instead.
