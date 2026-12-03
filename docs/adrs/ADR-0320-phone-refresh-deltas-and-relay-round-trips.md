# ADR-0320: phone refreshes carry only what changed; reads stop queuing behind a snapshot

Date: 4 Dec 2026. Status: accepted for the lane `lane/sync-relay` (squad-mobile ADR-0040 is the phone side).

## Intent

The person keeps Squad for iPhone open on a chat, at home or away, with a
realistic squad. They want it to cost little data, to feel instant on the same
Wi-Fi and close to it through the relay, and to keep working with an older
Mac or an older phone. Done means: a quiet refresh moves a few hundred bytes
instead of tens of kilobytes; a reply that lands moves that reply, not the whole
chat; the relay round trip is measured against the local one, both ways, with
p50/p95 before and after; nothing about pairing, encryption or receipts changes.

Proof: `services/squad-api/scripts/bench-mobile-sync.mjs` runs a real bridge
(isolated home, fixture identity) with 30 members, three group chats of 60
messages, a 30-turn chat with long replies and one turn for everyone else, pairs
a phone on the local network with the Squad API relay running locally in
Miniflare (never deployed), and measures bytes and round trips from Node and
from the Swift `MobileClient` the app ships (squad-mobile `SquadMobileProbe
--bench`). Logs and JSON: `/tmp/squad-evidence/sync-relay/bench-*.{log,json}`.

## Context: what was measured before

Bytes the phone received per refresh (the encrypted packet, HTTP body), same on
both routes because the relay forwards the packet unchanged:

| refresh | whole reply |
|---|---|
| `snapshot` (30 members, 3 groups) | 17.7 KB |
| `conversation` (30 turns, ~1.5 KB replies) | 50.3 KB |
| `group.conversation` (60 messages) | 33.2 KB |
| `inbox`, `announcements` (empty here) | 0.3 KB each |

The app asks `conversation` every 3 s with a chat open (1 s in a voice chat),
`snapshot` and `announcements` every 8 s, `inbox` every 30 s. A minute with a
chat open, one reply landing: 38 requests, **1,147 KB** received.

Round trips, and the surprise. The lead's hypothesis was that the phone
reconnects or handshakes per request on the relay path. It does not:
`URLSessionTaskMetrics` on the Swift client counted 0 new connections in 40
relay polls and 1 in 10 relay sends (the first). Same Wi-Fi and relay were
within a few milliseconds of each other locally (relay conversation p50 31.8 ms
vs local 38.9 ms in the interleaved before run). What did cost time:

1. **A snapshot blocked every other phone request.** `service.packet` ran every
   command, reads included, one at a time. A 30-member snapshot makes 72 bridge
   calls; the slowest is `/api/harnesses` (engine detection), measured at
   0.46–0.79 s on a quiet bridge and **7.9 s** on the bench's busy one. A chat
   poll that arrived during a snapshot waited for it: p50 **10.1 s** in the
   first run, 0.57 s in the second (snapshot alone p50 7.7 s and 2.2 s).
2. **Home's 8-second refresh opened a new connection every time** on the local
   route: the listener's `keepAliveTimeout` was 5 s (Swift: 6 of 6 new).
3. **Away from home, every 30 s a chat refresh waited ~2 s** for the stale
   home-address probe to time out before going to the relay (phone side,
   squad-mobile ADR-0040): p95 2,081–2,095 ms against p50 37–53 ms.

## Decision

**Incremental refresh, contract 0.15** (`server/mobile/sync.mjs`, documented
in squad-mobile `docs/host-contract.md`). The snapshot lists capability `sync`.
A phone that saw it adds `since` (`""` or the etag it holds) to `snapshot`,
`conversation`, `group.conversation`, `inbox`, `tasks`, `announcements`. The
service strips `since` before the adapter runs, so the adapter's strict schemas
and the commands are unchanged; it builds the whole reply as before and answers
with the whole reply plus an etag, `unchanged`, or a delta: changed top-level
fields, and per keyed list the new or changed items plus the id order when it
changed. The computer keeps only fingerprints (hashes per field and per item)
of the last two replies per phone, command and parameters, in memory, at most
400 keys, forgotten when the phone is disconnected. An unknown `since` gets the
whole reply. Phones that never send `since` get exactly the old reply.
`computer.connectedAt` is outside the etag because it changes on every call.

**Reads run alongside other phone requests.** Commands that only read
(`snapshot`, the conversations, inbox, tasks, announcements, avatar, profile
and runtime reads, marketplace reads) no longer enter the one-at-a-time chain;
everything with an effect still does, in order, with receipts as before. A
read is classified by decrypting it with the paired device's key before it
runs; anything that fails to classify takes the old path. A read that finishes
after its phone was disconnected is refused with the same 401 it would have
got in line.

**The snapshot reads the engine catalog through a 30-second cache**, refreshed
in the background once stale. The runtime pages (`member.runtime*`) still ask
afresh.

**The local listener keeps idle connections 30 s** (was 5 s), longer than
Home's 8-second refresh.

## Measured after

Interleaved runs on the same machine, the before run with this change reverted
(server files and the phone's `MobileClient` from origin), then the after run:

| | before | after |
|---|---|---|
| quiet `conversation` refresh | 50.3 KB | 0.3 KB |
| quiet `snapshot` refresh | 17.7 KB | 0.3 KB |
| quiet `group.conversation` refresh | 33.2 KB | 0.3 KB |
| `conversation` after a new turn | 50.2 KB | 3.8 KB |
| `snapshot` after a new turn and group line | 17.5 KB | 1.5 KB |
| `group.conversation` after a new line | 33.1 KB | 1.7 KB |
| a minute with a chat open, one reply landing | 1,147 KB | 84 KB |

Round trips, p50 / p95 in ms, interleaved runs (`bench-before2`, `bench-after2`).
The Swift rows are the app's own `MobileClient`; local is the Mac's listener,
relay is the Squad API in Miniflare forwarding to the Mac's relay socket.

| | before | after |
|---|---|---|
| Swift, same Wi-Fi, chat poll (n=40) | 38.9 / 86.2 | 30.1 / 68.4 |
| Swift, relay, chat poll (n=40) | 31.8 / 75.0 | 27.8 / 44.0 |
| Swift, same Wi-Fi, send a message (n=10) | 49.2 / 126.3 | 38.2 / 96.2 |
| Swift, relay, send a message (n=10) | 48.6 / 270.7 | 34.6 / 73.7 |
| Swift, away (home address dead, relay), chat poll every 3 s (n=40) | 37.2 / 2,095 | 33.8 / 110.8 |
| Swift, Home refresh every 8 s (n=6) | 2,178 / 3,544, 6 of 6 new connections | 126 / 1,106, 1 of 6 |
| Node, chat poll while a snapshot is built (n=15) | 565 / 636 | 73 / 82 |
| Node, snapshot alone (n=15) | 2,222 / – | 81 / – |

The first, busier pair of runs (`bench-before`, `bench-after`) showed the same
shape at larger scale: chat poll during a snapshot p50 10,093 → 229 ms,
snapshot alone p50 7,738 → 154 ms, away p95 2,081 → 156 ms. Send round trips
have n=10 and moved within run-to-run noise; they are not claimed as improved.
The relay and the local route stay within a few milliseconds of each other in
both directions here, because the relay runs on the same machine.

## Consequences

- The computer still builds every whole reply to fingerprint it: this saves
  bytes on the wire and the phone's decoding, not the computer's work. A host
  that knew what changed without building the reply would need change
  tracking in the bridge, which was not attempted.
- Fingerprints live in memory. A restart costs each phone one whole reply per
  command; nothing is persisted.
- A delta replaces a changed item whole: a streaming reply that grows by a
  sentence resends that turn (~1.5–3.8 KB here), not the sentence.
- Reads no longer wait for each other or for sends. Two reads of the same
  thing can now overlap; the phone keeps the latest it receives. A read and a
  send can interleave on the computer exactly as a desktop window and a phone
  already could.
- The engine line in a snapshot can be up to 30 s behind an engine being
  installed or signed in; route health (cooldowns, fallbacks) is still read
  fresh per member.
- No persistent phone↔relay socket was built: the measurements showed the
  phone already reuses one connection to the relay while a chat is open. The
  relay Worker's per-request D1 lookup of the room was left as it is; locally
  it costs nothing measurable and production latency was not measured, since
  nothing was deployed.
- The local relay in Miniflare has no internet round trip and no TLS, so the
  relay numbers here are the relay's own overhead, not what a phone on 5G sees.

## What was learnt

- The first diagnosis, per-request handshakes on the relay, was wrong;
  counting connections settled it in one run.
- The biggest latency was not the transport at all but a 7.9 s engine
  detection inside every snapshot, serialized in front of every chat poll.
  Profiling the adapter's bridge calls (the bench's profile section) found it.
- The bench's first session loop used timers and overlapping requests and
  undercounted (40 vs 29 requests); it was replaced by a fixed schedule so both
  runs make the same 38 calls.
