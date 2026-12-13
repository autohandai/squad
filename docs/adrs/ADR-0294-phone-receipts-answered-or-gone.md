# ADR-0294: A phone's command receipt is answered or gone

Status: accepted, 2026-11-30. Amends ADR-0211 (paired phone companion). From
the implicit state machine review (`docs/research/implicit-state-machines.md`
on `research/implicit-state-machines`, finding D18, top ten #5).

## Context

Every phone command with an effect (`message`, `delegate`, `group.message`,
`card.act`, `marketplace.add`, `marketplace.publish`,
`marketplace.unpublish`) is receipt-protected in `server/mobile/service.mjs`:
the receipt `peerID:requestID` is saved as accepted, the command runs, and
the reply is saved on it. A retry with the same request id replays the
reply, so the phone can resend after a lost answer without doing it twice.

What the code actually did, read and then reproduced by
`scripts/check-mobile-receipts.mjs` before the fix:

- **A failure poisoned the request.** When `execute` threw, the catch
  answered `{ok: false, error}` but the receipt stayed accepted with no
  reply. Every retry of that request then got "Delivery was interrupted and
  is unconfirmed…", which ADR-0211 reserves for a computer that stopped
  between accepting and answering. The phone's Retry could never succeed;
  only a new message (a new receipt) could. A publish `409 version_conflict`
  or a busy member was enough. This is the computer-side twin of squad-mobile
  `946fc1f`, where a passing failure was treated as final.
- **Nothing was ever pruned.** Receipts outlived their phone (revoke and
  disconnect left them), and at 10,000 the store threw "receipt store is
  full" for every receipted command, forever.

## Decision

- **Three states, one of them absent.** A receipt is *accepted* while its
  command runs and *answered* once the reply is saved on it. A command that
  throws removes its receipt and answers with its own error, so Retry runs it
  again. Only a receipt left accepted (the computer stopped mid-command)
  answers "Delivery was interrupted", as ADR-0211 intended.
- **Failures are not replayed.** The review suggested keeping failed receipts
  and replaying the failure. That would make a passing failure final for the
  request id, which is the bug. A retried `message` cannot run twice either
  way: the member queue dedupes on the same request id
  (`QueueStore.enqueue` `clientRequestId`, `scripts/check-mobile.mjs`).
- **Receipts expire after 30 days**, are pruned on the next accepted write
  (no extra write), and past the limit (10,000) the oldest go first instead
  of the store refusing. 30 days, not the review's 7: the phone keeps an
  unconfirmed message until it reconnects, with no expiry of its own
  (squad-mobile ADR-0011), and a message retried after its receipt expired
  would run again.
- **Revoking or disconnecting a phone removes its receipts.**

## Consequences

- `scripts/check-mobile-receipts.mjs` (in `check:mobile`) covers a failure
  then a successful retry, a seeded crash still reading as interrupted, the
  limit, the 30-day expiry and revoke. It failed on "a failed command keeps no
  receipt" before the change.
- A command that throws after part of its effect landed would run that part
  again on Retry. Superseded by the amendment below.
- Left as it was: receipts still live in `mobile-devices.json` beside the
  device keys, and each command still clones and rewrites that whole file
  twice. With pruning the file stays bounded, so a separate file was not
  worth the migration now.

## Amendment, 2026-11-30: Retry never repeats a partial effect unseen

Review of the first version. "A command that throws removes its receipt"
meant a command that threw after part of its effect ran that part again on
Retry: a group post already written to the channel was posted again, and a
publish already sent was sent again. The Consequences above named that and
left it; it should not have been left.

What each receipted command does on a repeat, read from its handler:

- `message`: the queue dedupes on `clientRequestId` (`mobile_<device>_<request>`).
  Safe to run again.
- `delegate`: `assignments.assign` keys the task on the person and the
  request id and, if the task exists, resumes its enqueue instead of making a
  second one. Safe.
- `marketplace.add`: made a card `marketplace:<device>:<request>` with
  `cards.set`, so a repeat reset an add the window had already made back to
  `requested`. Now a repeat with the same request id returns the card it
  already made. Safe.
- `marketplace.unpublish`: a delete. Safe.
- `group.message`, `marketplace.publish`, `card.act`: not safe once begun.

Decision:

- **Safe commands** (`SAFE_TO_RERUN` in `server/mobile/service.mjs`) drop
  their receipt on a failure, as before, so Retry runs them again.
- **The rest re-run only if they failed before their first effect.** The
  service passes `effects` to `execute`; a handler calls `effects.begin()` just
  before its first effect (the channel sync write for a group post, the
  publish call, the card decision). A failure before that drops the receipt.
  A failure after it is saved as the receipt's answer,
  `{ ok: false, outcome: "unknown", error: "<reason>. It may have partly happened. Check on your computer before you send it again." }`,
  and every retry with that request id gets the same answer without running
  anything. A 4xx (not 408) from the marketplace on publish calls
  `effects.refused()`: the marketplace refused, so nothing was published.
- **A crash between accepted and answered** answers with `outcome: "unknown"`
  too (same text as before).
- **The phone** (host contract 0.15, squad-mobile ADR-0029 amendment) never
  retries an unknown outcome on its own and offers Discard or Send again,
  where Send again is a new message with a new request id.

Evidence (`scripts/check-mobile-receipts.mjs`): for `group.message`,
`marketplace.publish` and `card.act`, a throw after `effects.begin()` answers
`outcome: unknown`, and a retry with the same id answers the same without
running again. A throw before it, or a marketplace refusal, runs again on
Retry. `delegate` and `marketplace.add` stay retryable. The real
`marketplace.add` handler, failing after its card was made and then
retried, writes the card once and keeps the window's `added` state. Shown
failing on purpose: with the earlier `service.mjs` the check fails first at
"a crash mid-command is an unknown outcome too", and with the earlier
`marketplace.mjs` at "Retry does not write the card again". The per-command
cases use a fake `execute` shaped like each handler, not the handlers
themselves (except `marketplace.add`).

Left: whether `card.act` is in fact safe to repeat. Its permission path
re-checks the card state, but its team and schedule paths were not all
read, so it is treated as unsafe. A command whose handler forgets to call
`effects.begin()` is treated as "failed before any effect": the old
behaviour, and the risk this amendment exists to close. Only the three
commands above call it.

2026-12-01: [ADR-0300](ADR-0300-messages-wait-for-the-computer-and-run-once.md)
narrows "a crash between accepted and answered": a safe command (`message`,
`delegate`, `marketplace.add`, `marketplace.unpublish`) runs again instead of
answering unknown. The rest are unchanged.
