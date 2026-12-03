# ADR-0330: The Apple Watch reaches the Mac with a narrower key derived from the phone's

Status: accepted, 4 December 2026. Phone side: squad-mobile ADR-0048. Host
contract 0.20 (0.19 is ADR-0329's). Bridge only: the Squad API is unchanged
and needs no deploy.

## Intent

What the person wants: "Apple Watch. See who needs you, approve requests,
and reply to a member by dictating on your wrist."

Done, from their side: the Watch shows who is waiting on them and answers
Allow or Deny or a few spoken words, also while the iPhone is locked in a
pocket; an answer runs once however many devices sent it; the Watch can do
less than the phone, and disconnecting the phone on the Mac disconnects the
Watch.

Proof planned: a check script against the service and against a real bridge
process (`scripts/check-mobile-watch.mjs`, part of `bun run check:mobile`),
with a key vector the phone's tests share.

## Context (what was there, with what was read)

- A paired phone holds one device key. Every packet is sealed with it and
  names the phone's `deviceID` as `peerID`; `service.mjs` looks the device
  up by that id and opens the packet with its key.
- The relay (`services/squad-api/src/mobile-relay.ts`) accepts packets of
  `kind: pair | device` only, under a strict schema, and checks
  `row.device_id === packet.peerID` against the relay token. A new packet
  kind, or a second peer id per phone, would need a Worker change and a
  deploy.
- The phone keeps its pairings in a Keychain item readable only while the
  phone is unlocked (`WhenUnlockedThisDeviceOnly`, squad-mobile ADR-0036),
  and its unsent messages in files with complete file protection
  (ADR-0041). A Watch that asks the phone to send for it gets nothing from a
  locked phone unless Squad happens to be in memory.
- Presence: `notePresence` records each device packet, and `push.mjs` does
  not push to a phone that reached the Mac in the last 12 s (ADR-0324).
- Members' questions (`squad_ask`, `/api/chat/questions`) were not offered
  to phones at all: only a `SQUAD_QUESTION` notification said one existed.

## Decision

1. **A Watch key, derived, not paired.** Watch key = HKDF-SHA256(device key,
   salt empty, info `autohand-squad.mobile/1/watch`, 32 bytes)
   (`server/mobile/watch.mjs`). The phone derives the same key and hands it
   to its Watch. The Mac stores nothing new: it derives the key when a
   packet does not open with the device key.
2. **Same packet, same peer.** A Watch packet is `kind: device` with the
   phone's `deviceID` and, through the relay, the phone's relay token. The
   relay cannot tell the two apart and did not have to change.
3. **A short list.** `openDevice` tries the device key, then the Watch key.
   A packet the Watch key opened may run `snapshot`, `inbox`, `conversation`,
   `message`, `card.act` (only `permission:*` cards, only `allow_once` or
   `deny_once`) and `question.answer`. Anything else, and any `since`
   parameter, is refused with "This action is unavailable from Apple Watch.
   Use Squad on your iPhone." The snapshot a Watch gets does not list
   `sync`, so a client that follows capabilities never sends `since`.
4. **Receipts are shared, presence is not.** Receipts stay keyed by
   `peerID:requestID`, so the answer to one notification (`push-<pushID>`),
   sent by the phone and by the Watch, runs once. A Watch packet does not
   count as the phone being present, or a glance at the wrist would stop
   the phone's notifications for 12 s.
5. **Questions reach phones.** `inbox` gains `questions: [{ id, memberID,
   memberName, question, options, at }]` (capability `questions`), and
   `question.answer { questionID, answer }` → `{ answered, reason? }`,
   receipted, posts to the bridge's own `/api/chat/question`.
6. Capabilities `questions` and `watch` are listed when cards are.

## Why not the other way (the phone sends for the Watch)

Considered first, and the one that needs no key off the phone. Rejected on
what the phone does while locked: its pairing keys cannot be read, so a
decision tapped on the Watch would wait for the person to take the phone
out and unlock it, which is the thing the Watch is for avoiding. Making it
work means moving the phone's pairing key to `AfterFirstUnlock`, weakening
every phone to serve the ones with a Watch. The phone's key protection is
unchanged by this ADR.

## Consequences

- A second secret exists, on the Watch (its Keychain, this device only,
  readable while the Watch is unlocked). It cannot recover the device key
  (HKDF is one-way), but it can do everything on the short list. `message`
  is on that list: a person with the Watch key can ask a member to do
  things, exactly as from the phone's chat. What is refused is everything
  administrative: profiles, runtime, marketplace, groups, tasks, pairing,
  push registration, schedule and team decisions.
- The Mac cannot disconnect a Watch by itself and does not list it:
  disconnecting the phone is the only way, and it takes the phone with it.
  A Watch sold or lost while unlocked is handled by disconnecting the phone
  on the Mac and pairing again.
- The Mac cannot tell whether a `message` came from the phone or the Watch
  in its own records (the adapter gets `meta.watch`, nothing stores it).
- An older Mac never lists `watch`; the Watch says to update Squad on that
  Mac and does not send it packets it would count as bad keys.
- Left undone: a member's uploaded picture for the Watch (`avatar` is not
  on the list; the Watch shows the bird or an initial); schedule and team
  cards from the Watch (the Watch says to decide on the iPhone).
- Every wrong-key packet now costs a second AEAD attempt before the bad-key
  count rises. The limit of failed attempts is unchanged.

## Evidence

- `node scripts/check-mobile-watch.mjs`: PASS. Covers: the vector
  `6990bf6e…3d35` for a device key of 32 bytes of `0x07` (the phone's test
  uses the same); each allowed command; each refused one; `since` refused;
  no `sync` in a Watch snapshot; a card action other than a permission's
  refused; the same receipt from phone and Watch running once; presence
  untouched by a Watch packet; a disconnected phone's Watch key refused;
  and, against a real bridge process, `inbox.questions` and
  `question.answer` for a question that is no longer waiting.
- `bun run check:mobile`: exit 0, with the new script added to it.
- origin/main moved while this was written (ADR-0329, the phone's Lock
  Screen activity). It was merged into this lane because both change the
  capability list, the command list and `check:mobile`; the list of what a
  Watch may run is closed, so `activity.register` is refused for a Watch
  without being named. `bun run check:mobile` after the merge: exit 0, 11
  scripts pass.
- Not exercised: a question a running member is really waiting on (it needs
  a live engine run that calls `squad_ask`). The empty list and the "no
  longer waiting" reply are what ran.

## What was learnt

- First plan: give the Watch its own pairing (its own `deviceID`). Reading
  the relay showed that means a Worker change, a deploy and a migration for
  a second token, and a Watch that must scan a code. Deriving from the
  phone's key and reusing its identity needed none of it.
- The first Watch snapshot listed `sync`; the client then sent `since`,
  which the short list refuses. The host leaves `sync` out for a Watch
  rather than accepting `since`, so fingerprints stay per phone.
- Counting Watch packets as presence looked harmless and would have
  silenced the phone's notifications whenever the Watch app was open.
