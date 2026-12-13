# Implicit state machines in Squad for iPhone and Squad desktop

Research, 30 Nov 2026. Read-only: nothing was built, run or changed in product code.

## Scope and method

- **iPhone:** `squad-mobile` `main` at `29a9a97`, read from a frozen `git archive` copy. Tab bar and presence findings were also compared against `lane/chat-publish-finish` (`63cff92`), which carries the unmerged ADR-0018 amendment (`7f6c665`, `82d351d`, `65ad72c`). Line numbers are on `main` unless marked *lane*.
- **Desktop:** `autohandSWE` `main` at `eca20d2`, read in a clean worktree. That covers `src/`, `src-tauri/src`, `server/`, `services/squad-api`, `daemon/src`.
- **How it was read:** four parallel read-only passes (phone core, phone features, desktop frontend, desktop server), then a second read by hand of the claims that drive the ranking.
- **Evidence labels:**
  - **Confirmed** means the code path alone proves it.
  - **Suspected** means it also depends on timing or runtime behaviour nobody observed.
  - **Re-read** marks findings whose quoted lines were checked a second time, by hand.
  - None of these bugs has been seen in a running app during this research.

What counts as an implicit state machine here: a lifecycle held in several booleans, optionals or status strings, changed from more than one place, with no single state type and no transition function. The calibration bugs show the cost:

| Bug | What happened | Shape |
|---|---|---|
| squad-mobile `946fc1f`, ADR-0023 | Onboarding outbox `shouldDrop` treated every 4xx except 429 as final, so a 405 from an undeployed route discarded answers | Retry policy as an allow-list with no shared contract |
| `7f6c665` / `82d351d`, ADR-0018 amendment | The tab bar showed raw presence "Working" for an unreachable computer's members while Home gated it | Derived state recomputed per call site |
| `65ad72c` | A UI test left the fixture host offline | Toggle with no restore on failure |
| autohandSWE #87 / #86, ADR-0289 | Channel sync resent the whole history; typing redrew every message | Sync state not tracked per item |

Every one of these recurs below in a new place.

## Counts

| Repo | Machines | Already explicit and mostly sound (not counted) |
|---|---|---|
| Squad for iPhone | **26** | `VoiceChatMachine` (Voice.swift:179-257), the `ConnectionState` type (exists but is never stored) |
| Squad desktop | **32**: 16 frontend/Tauri, 16 server/daemon/API | `voice-input.js`, `read-aloud.js`, `update-status.js updateView`, `goal-manager.mjs` (`transition()` 97-100, refuses terminal 105), queue restart recovery (`queues/store.mjs` 72-90) |

## Top 10: fix first (risk × usage)

| # | Machine | Repo | One line | Evidence | Severity | Effort |
|---|---|---|---|---|---|---|
| 1 | Member chat send queue ([P10](#p10-member-chat-send-outbox-and-queue)) | iPhone | A second queued message never sends: `sendNextQueued()` calls `sendPending()` while `sending` is still true (the `defer` hasn't run) | Confirmed, re-read | User-visible, every offline or fast follow-up send | S |
| 2 | Ownership boot ([D1](#d1-ownership-boot)) | desktop UI | One failed `/api/ownership/context` poll or SSE error calls `leave()`, which unmounts the app; the next success does a full `location.replace('/squad')`, killing in-flight streams and the route | Confirmed, re-read | User-visible on any bridge blip | M |
| 3 | Member run lifecycle ([D17](#d17-member-run-lifecycle)) | desktop server | A turn the person stopped is rewritten to `completed`/`failed` when the late result lands; the run-status vocabulary is copied in 6+ places across JS and Rust, which disagree | Confirmed, re-read | User-visible drift (history vs routine vs phone) | M |
| 4 | Keychain credentials ([P4](#p4-keychain-credentials)) | iPhone | If `credentials.load()` fails once (locked background launch), `computers` stays empty for the session, and the next pairing saves `[new]` over every stored pairing | Code confirmed, trigger suspected, re-read | Data loss | S-M |
| 5 | Phone receipt store ([D18](#d18-phone-receipt-store)) | desktop server | If `execute` throws, the receipt keeps no reply, so every retry of that request gets "Delivery was interrupted…" forever; there is no pruning, and the store hard-fails at 10,000 | Confirmed, re-read | User-visible, eventual outage | S |
| 6 | DM chat turn ([D4](#d4-dm-chat-turn-lifecycle)) | desktop UI | Navigating away unmounts `<Conversation>` while `sendChat` keeps streaming; on return there is no Stop, Enter sends a second turn, and DM streams have no client time limit | Confirmed | User-visible, most-used surface | L |
| 7 | Permission requests ([D19](#d19-permission-requests-and-questions)) | desktop server | `pending.delete()` runs before `await sdk.permissionResponse()`; if the engine rejects, the card is gone (410) and the engine keeps waiting | Confirmed, re-read | Hang | S |
| 8 | Presence through reachability ([P1](#p1-computer-reachability-and-presence-gating) + [D3](#d3-bridge-reachability-presence-and-orphan-recovery)) | both | Gating lives at each call site; on the lane `MemberAvatar`'s dot still reads raw presence in 4 views; desktop's channel "is typing" line ignores reachability | Confirmed, re-read (phone) | User-visible, the #2 calibration class again | S |
| 9 | Tab bar preferences ([P19](#p19-tab-bar-preferences)) | iPhone | Members "Off" with any pin reverts to "Pinned" on every decode (`init` replays pins through `pin()`, which flips `.off`); orphan pins count toward the limit and can't be removed | Confirmed, re-read | User-visible | S |
| 10 | Member queue ([D20](#d20-member-queue)) | desktop server | A user-cancelled queue item is emitted as `chat.finished: failed` ("X could not reply"); finished items are never pruned and the whole file is rewritten on each progress event | Confirmed, re-read | User-visible, slow growth (#87 shape) | S |

**Next ten**, roughly in order:

1. Voice chat "Thinking…" has no exit ([P16](#p16-voice-chat-session))
2. Update error wiped by auto-check, leaving "Installing…" forever ([D6](#d6-updates-ui-bridge-lock))
3. Team build reports success before the team exists ([D8](#d8-team-build))
4. Team relay sync full resend and head-of-line block ([D21](#d21-team-relay-sync))
5. Daemon drain with no lease ([D22](#d22-daemon-admission))
6. Phone pairing cancel/approval drift on both sides ([P3](#p3-pairing-phone-side), [D9](#d9-phone-pairing-ui), [D23](#d23-phone-pairing-host-side))
7. Handoff cancel overwritten by a late result ([D7](#d7-handoffs-and-tasks))
8. Profile rebase silently drops a clash ([P24](#p24-profile-edit-and-rebase))
9. Onboarding outbox flush only at launch ([P8](#p8-onboarding-outbox))
10. Fixture host has no reset ([P25](#p25-fixture-host-test-state))

---

## Cross-cutting findings

1. **No shared status contract between the phone and the computer.** Each side parses host strings its own way:
   - Phone: `TurnPhase` (ChatOutbox.swift:64-76), `TaskStatus` (Delegation.swift:191-212), `ActionCard.State` (Conversations.swift:179-181), raw `GroupDelivery.status`, raw `PairingStatus.state` (PairComputerView:119, :125), and marketplace add, where unknown values decode as `requested` (Marketplace.swift:141).
   - Computer: `messageStatus` groups (server/mobile/adapter.mjs:27), raw 1:1 turn status (263), the Inbox filter `['failed','stopped','blocked','error']` (133) for values runs never take, delegate status sent raw (283).
   - `docs/host-contract.md` does not list pair states at all.
   - `946fc1f` was the same gap on the HTTP side: retry policy with no contract.
   - **Recommendation (M):** one JSON schema of contract enums in `docs/host-contract.md`. Codable enums with `unknown(String)` on the phone, `toPhoneStatus(kind, status)` on the host. A contract test in both repos runs against the same fixture file.
2. **The run-status vocabulary is duplicated across JS and Rust on the desktop:**
   - JS: `isLiveRun` server.mjs:4798-4800, `history.mjs:18-19`, `presence.mjs:14` (its comment admits it mirrors App.jsx), server.mjs:1032/1034.
   - Rust: daemon.rs:2136-2138 (no `launching`), desktop_tray.rs:252, analytics.rs:424/567.
   - server.mjs:6451 counts `rejected`, which the bridge never sets.
   - **Recommendation:** `src/lib/run-status.js` as the single source, plus a test that diffs it against the Rust list.
3. **Persist-then-act with no recorded outcome:**
   - phone receipts (D18);
   - phone card claims (D24);
   - daemon.rs:1099-1125, which writes `queued` and returns `running`;
   - the Telegram offset (D30);
   - the iCloud request records (P6);
   - the phone chat outbox (P10).
   A crash or throw between "accepted" and "answered" leaves a state with no exit.
4. **Unbounded JSON rewritten whole on every change:** `queue.json`, `mobile-devices.json` receipts, relay push reconcile over `channels.json`, desktop `teamBuilds`. This is the #87 shape waiting for the next long history.
5. **Stale-response races after `await`.** No generation stamp in:
   - phone store refresh (P2), chat refresh (P21), marketplace (P22), publish preview (P23);
   - desktop runs poll (D11), channel reload (D5), git bind (D5).
   **The fix is the same everywhere:** capture a token before the await and drop the write if it changed.
6. **Toggles with no restore on failure.** These are the `65ad72c` class:
   - fixture host offline, approval mode and read-only;
   - desktop PhoneStep enabling phone connections (D9);
   - phone `unrecognised` cleared when a refused computer goes offline (P1).
7. **Desktop has no reducers.** App.jsx holds 274 `useState` calls, and there is no `useReducer` in `src/`. Every UI machine below is a cluster of setters called from several handlers. The four modules that are already explicit are pure functions with `scripts/check-*.mjs` table tests, and they are the pattern to copy.

---

## Squad for iPhone (26)

Paths are relative to `squad-mobile/`.

### P1. Computer reachability and presence gating

- **State:** `App/SquadStore.swift`. Eight parallel collections:
  - `snapshots` :23, `connectionErrors` :24, `lastRefreshed` :25, `verified` :28
  - `unrecognised` :30, `activeRoutes` :33, `localNetworkDenied` :35, `failureStreak` :50
  - `state(of:)` (:131-134) re-derives the state on every read. `ConnectionState` (:15-18) is never stored.
- **Mutations:**
  - snapshots :324, :355
  - connectionErrors :324, :361, :393
  - verified :137 (`markStale`, from SquadMobileApp.swift:46), :324, :364, :394
  - unrecognised :365, :395; localNetworkDenied :366, :396
  - activeRoutes :324, :353; failureStreak :325, :362, :387; lastRefreshed :326, :363
- **States:** Unknown, Live, Probation (one failure swallowed when verified and within 45 s, :389-391), StaleAfterResume, Offline(reason), Refused, LocalNetworkBlocked.

```mermaid
stateDiagram-v2
  [*] --> Connecting
  Connecting --> Connected: snapshot ok
  Connected --> Probation: 1 failure, verified, <45s
  Probation --> Connected: ok
  Probation --> Offline: 2nd failure or >45s
  Connected --> Connecting: scene active (markStale)
  Connecting --> Offline: any failure (no tolerance)
  Offline --> Refused: deviceNotRecognised
  Refused --> Offline: any other error (bug: should stay Refused)
  Offline --> Connected: ok
```

- **Illegal or missing:**
  - `disconnect` (:321-329) leaves `unrecognised`, `localNetworkDenied` and `inboxFetchedAt` behind.
  - `add` (:309-315) resets nothing.
  - Callers derive state three ways: `state(of:)`, raw `connectionErrors` (PairComputerView:363), raw `isUnrecognised` (HomeView:117, ComputerDetailView:26).
- **Bugs:**
  - *Confirmed, re-read on lane:* raw presence is still shown for an unreachable computer's members.
    - The cause is `MemberAvatar.showsPresence = true` drawing `PresenceDot(presence: member.presenceState)` (MemberAvatar.swift:11, :18).
    - The ungated callers are NewMessageSheet.swift:119, ChatChrome.swift:150 (EmptyChat, non-decorative, so VoiceOver reads it), ComputerDetailView.swift:203 and PairComputerView.swift:375.
    - On `main`, MemberChatView:467, MemberPickerView:40/46/67, InboxView:72 and ShellTabBar:82 are also raw. `82d351d` fixes those, but only on the lane.
    - The lane `ShellTabBar.presence` default is `{ $0.member.presenceState }` (*lane* :152). Its doc comment says it is live, but the default is raw. Both current callers pass `livePresence` (SquadRootView *lane* :231, TabBarSettingsView *lane* :88), so it is a trap rather than a bug.
  - *Confirmed:* a refused computer that later goes unreachable loses "Pair again" (`else { unrecognised.remove(...) }`, :395). Local-network-denied does the same (:396).
  - *Confirmed:* after re-pairing, `add()` keeps the old error and refused flag. The pairing done step says "hasn't answered yet" (PairComputerView:363/385), and Home shows the "no longer recognises" banner until the next refresh.
  - *Suspected:* resume flicker. `markStale` runs on every inactive-to-active change, Control Center included (SquadMobileApp:44-46).
- **Severity:** user-visible.
- **Recommendation (M):**
  - One `ComputerLink` enum per computer, one `reduce(event:)`.
  - `store.presence(of:)` and `store.engine(of:)` as the only read paths, with `presence` a required `MemberAvatar` argument.
  - A transition-table test where Refused stays Refused on unreachable.

### P2. Store refresh concurrency

- **Loop:** SquadMobileApp:44-53 (8 s, or 2 s while `hasUnconfirmedFailure`, SquadStore:140), plus `watchNetwork` :145-153.
- **Ad-hoc refreshes:** PairComputerView:123, HomeView:54,177, AccountsView:48, SquadMembersView:57,105, ComputerDetailView:239, MemberChatView:550, GroupChatView:182, SquadStore:228,257,280.
- **Bugs:**
  - *Suspected:* the task-group fan-in (:335-337) waits for the slowest computer. That can be 2 s probe + 25-30 s relay + 60 s iCloud (MobileClient:107), plus inline inbox, link and announcement calls (:367-383). One sleeping computer stalls every other computer's status.
  - *Suspected:* there is no generation stamp, so an older snapshot can overwrite a newer one (:355), and a late failure bumps `failureStreak` after a success (:386).
  - The chat's own poll (MemberChatView:220-224) never feeds the store.
- **Severity:** flaky.
- **Recommendation (M):** a per-computer coalesced refresh with a generation token, and independent loops.

### P3. Pairing (phone side)

- **State:** `App/PairComputerView.swift`:
  - `code` :20, `scanner` :21, `pairing` :22, `explaining` :24, `problem` :25
  - `waiting` :26, `attempt` :27, `manualEntry` :28, `connectedID` :29, `waitingSince` :30
  - The step is derived at :41-43. The claim task is keyed by `"deviceID-attempt"` (:89).
- **Mutations:**
  - pairing :280, :414, :425; explaining :279, :413, :425
  - problem :81, :84, :104, :125, :128, :412, :416, :423, :425
  - waiting :104-105; attempt :423; connectedID :121
  - code :79, :197, :426; manualEntry :72, :77, :79, :176, :427; scanner :71, :72, :154
- **Host states:** `pending`/`approved`/`rejected` (fixture-host.mjs:625-645) are compared as raw strings (:119, :125) and are undocumented in host-contract.md. Any other value keeps polling until the code expires.

```mermaid
stateDiagram-v2
  [*] --> Find
  Find --> Explain: local offer, not explained
  Find --> Claiming
  Explain --> Claiming: Continue
  Claiming --> Polling
  Polling --> Polling: pending / <=3 URLErrors
  Polling --> Done: approved and Keychain ok
  Polling --> Problem: rejected / error / expiry
  Problem --> Claiming: Retry
  Problem --> Find: New code
  Polling --> [*]: Cancel (claim stays live on host)
```

- **Bugs:**
  - *Suspected drift:* Cancel is enabled while waiting (:66-67). The device key lives only in `@State`, so a later approval on the computer leaves an orphan device.
  - *Suspected:* the fixture keeps an approved offer alive only 5 s (fixture-host:209-210). A phone that was backgrounded gets 401, which maps to "no longer valid" (MobileClient:304), while the computer has the device.
  - *Suspected:* `try store.add` (:120) can fail after a screen lock (`WhenUnlockedThisDeviceOnly`, CredentialStore:28).
  - *Confirmed:* only `URLError` gets miss tolerance (:117), so a relay 5xx (MobileClient:306-307) ends the wait at once. That is the `946fc1f` shape.
- **Severity:** user-visible, drift.
- **Recommendation (M, L with host withdraw):**
  - A step enum and reducer; persist the session while waiting.
  - A documented `PairState` contract enum with `expired`.
  - Treat relay 5xx as a miss.
  - A host `pair.withdraw` on cancel (see D23).

### P4. Keychain credentials

- **State:**
  - `computers`, mutated at SquadStore :94, :314, :323, :421
  - `install.marker` :75-80; UI-test resets :83, :88-92
  - CredentialStore.swift:8-34
- **Bug (code confirmed, trigger suspected, re-read):**
  - `do { computers = try credentials.load() } catch { self.error = error.localizedDescription }` (SquadStore:94-95) never retries.
  - The comment at :77-78 anticipates a locked background launch, the iCloud build registers for pushes (SquadMobileApp:68), and the store is built at App init.
  - In that state, `add()` builds `next` from the empty list (`var next = computers.filter {...}; next.append(computer); try credentials.save(next)`, :311-313). `SecItemUpdate` (CredentialStore:24) then replaces every stored pairing.
  - The error text also says "saved" (CredentialStore:39).
- **Bug (confirmed):** `disconnect(revoke:)` revokes and then saves, which is not atomic (:322).
- **Severity:** data loss.
- **Recommendation (S-M):**
  - A `loaded | unavailable(OSStatus)` state.
  - Retry on `protectedDataDidBecomeAvailable` or scene-active.
  - Refuse writes while unavailable.

### P5. Route selection (MobileClient)

- **State:** `lastRoutes` :100 (:193, :209), `probes` :101 (:196, :278, cleared :140), `cloud` :105 (:134). Order: local, tunnel, relay; iCloud only when everything was unreachable (:202-215). Adoption is in Routes.swift:83-124 via SquadStore:412-422.
- **Issues:**
  - *Suspected:* an `icloud` entry with an endpoint is validated and stored as an HTTP route, contradicting Routes:8-10.
  - `setICloud` runs in an init Task (SquadStore:102-104), racing the first refresh.
- **Severity:** maintainability.
- **Effort:** S.

### P6. iCloud packet carrier

- **State:** Cloud/CloudPacketCarrier.swift: `zoneReady` :28, `token` :29, `fetching` :30, `pending` :32, `peers` :35, `inbox` :36.
- **Per request:** Saving, then Polling (0.5-8 s backoff), then Replied, TimedOut (discarded :66-68), Cancelled or PullFailed.
- **Issues:**
  - *Suspected:* on cancel or pull failure the request record is not discarded, so the Mac may run it later (lifetime 600 s). The refresh loop cancels on every scene change.
  - The inbox entry for a cancelled exchange leaks (:139).
  - The token is memory-only, so each carrier refetches the whole zone.
- **Severity:** duplicate execution (suspected).
- **Recommendation (S):** discard the request record and clear its inbox entry in a `defer`.

### P7. Onboarding gate

- **State:**
  - `onboarding.completed`: read at SquadRootView:44, SquadMobileApp:26, AccountsView:20; written at SquadRootView:88, :298, AccountsView:197 (false), SquadStore:89.
  - `pendingPairLink: String??` :68 (:165-167, :297).
  - OnboardingView `page` :14, `showsPages` :17, `leavingWelcome` :27, `asking` :28 (:36, :47, :50, :145, :156).
  - QuestionsView `step` :14, `advancing` :17.
- **Issues:**
  - *Confirmed:* "Show welcome again" un-completes onboarding and tears the shell down (:73), cancelling open chats.
  - *Confirmed spec drift:* a per-question Skip fills `skipped` (Onboarding.swift:89-92), so "skip everything" still submits and sets `linkable` (OnboardingSender:55). ADR-0027 says skipping everything sends nothing.
  - A pair deep link during the questions drops the answers (SquadRootView:304-310).
- **Severity:** user-visible.
- **Effort:** S-M.

### P8. Onboarding outbox

- **State:** UserDefaults outbox (OnboardingSender:58, :74), a static `sending` :19 (:64-66), `shouldDrop` (Onboarding.swift:136, now `2xx || 400 || 413`), cap 5 (:128). It is flushed only at launch (SquadMobileApp:36) and after submit (:59).
- **Issues:**
  - After `946fc1f` the allow-list is still not a contract with the site, so a 409 or 422 retries forever.
  - *Suspected:* a submit during a running flush is skipped (:64), while the running loop iterates an older snapshot (:67). The new answers then wait for the next cold launch.
  - There is no flush on scene-active or when the network comes back.
- **Severity:** delayed data.
- **Recommendation (S):**
  - A delivery enum.
  - A contract test against the site validator (the ADR-0027 sink).
  - Flush on scene-active.

### P9. Onboarding link ledger

- **State:** OnboardingLink.swift `confirmed` :16, `lastAsked` :19, `inFlight` :59 (:38, :41-42, :47-48, :74-76, :78, :84), driven from SquadStore:373-376 and :329.
- **Issues:**
  - *Suspected:* `sentInstallID` is set when answers are queued, not when they are delivered (OnboardingSender:37-39), so the link can run before the answers arrive.
  - It is awaited inline in every refresh, which adds latency.
- **Effort:** S.

### P10. Member chat send, outbox and queue

- **State:**
  - MemberChatView `pending` :58, `queued` :60, `sending` :63, `sendError` :65
  - The outbox file (ChatOutbox.swift:29, legacy :31) and the queue file (OfflineStore.swift:54-57)
- **Mutations:**
  - pending :214, :666, :691, :708, :726; queued :211, :654, :707, :718
  - sending :682, :684 (`defer`)
  - sendError :219, :658, :665, :671, :689, :694, :711, :719, :727-728
  - Outbox writes :664, :688, :704, :725, ChatOutbox:40-41, NewMessageSheet:85
  - Queue writes :653, :705, :717, NewMessageSheet:89, OfflineStore:77-84

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Sending: send()
  Sending --> Idle: receipt, queue empty
  Sending --> Sending: receipt, next queued (intended, ADR-0011)
  Sending --> Unconfirmed: receipt, next queued (actual)
  Sending --> Unconfirmed: error (no auto retry)
  Unconfirmed --> Sending: Retry / reachability flip
  Idle --> Stale: file from earlier pairing
  Stale --> Idle: Discard
  Stale --> Sending: Send again
```

- **Bug (confirmed, re-read): the queue stalls after one message.**
  - Inside `sendPending`'s Task, the success path calls `sendNextQueued()` (:692), and `sendNextQueued` calls `sendPending()` (:709).
  - The `defer { sending = false }` (:684) has not run yet, so the nested call returns at `guard let pending, !sending` (:679).
  - The next message sits as `pending` and shows "Delivery not confirmed" until a reachability flip (:237) or a Retry tap. The poll (:220-224) never sends, and a restart sends only when `pending == nil` (:213).
  - The lane is unchanged, and no UI test drains a queue of two or more.
- **Bug (suspected data loss): two writers on one file.**
  - Visited tabs stay mounted (SquadRootView:94-103), and `openChat` (:281-294) can create a second chat view for the same member.
  - Each view saves the queue from its own memory (:653, :705), and NewMessageSheet appends to the same file (:84-89).
  - A mounted chat reloads `queued` only when it is empty (:211). Last writer wins.
  - Hidden chats also keep polling, call `markRead` (:569) and read replies aloud (:563).
- *Confirmed:* only an open chat ever sends. NewMessageSheet:66 promises "sends when it's back", and NewMessageSheet can queue behind a stale-pairing message without checking for it.
- **Severity:** user-visible; data loss (suspected).
- **Recommendation:**
  - (S) Immediate fix: clear `sending` before draining, or drain from the `defer`.
  - (M) Proper fix:
    - a store-level outbox actor per route with an entry-state enum;
    - one reducer that drains on receipt;
    - a table test plus a UI test that queues two messages offline.

### P11. Shell sheet and announcements

- **State:**
  - `ShellSheet` enum (SquadRootView:25-39) and `sheet` :65 (:167, :273-277, :282, :307, :320)
  - `presentedAnnouncements` :46/:319
  - in-memory `dismissedAnnouncements` (SquadStore:38, :403)
  - AnnouncementView `recorded` :15, `furthest` :14
- **Issues:**
  - *Suspected:* the guard at :316 checks only the shell's own sheet, so an announcement is marked presented (:319) while another view's sheet hides it.
  - A dismissal is kept in memory only, and an ack failure is swallowed by `try?` (:405).
- **Effort:** S.

### P12. Inbox and read marks

- **State:** `inboxes` :40 (:203, :211, :325, :369), `inboxFetchedAt` :46, `readMarks` :42 (:195; `markRead` runs on every chat poll, MemberChatView:569).
- **Issues:**
  - The decisions badge (:183-190) counts offline or refused computers.
  - *Suspected:* an older inbox fetch undoes `replaceInboxCard` (:209-212).
  - `markRead` uses max(lastMessageAt, phone clock) (:193) and compares ISO strings (:179), so a phone clock ahead of the computer hides unread chats.
- **Effort:** S.

### P13. Card decisions (chat and Inbox)

- **State:** chat `decisions`/`decidedCards` (MemberChatView:75, :78, act :268-288); Inbox `decisions`/`answered` (InboxView:13-14, act :120-137).
- **Issues:**
  - *Confirmed:* `answered` is never cleared, so the always-mounted Inbox never shows its empty line again (:49).
  - The two copies have drifted: `requestID` is computed before the guard in one and after it in the other (:271-272 vs :122-123).
- **Recommendation (S):** one `CardDecisionMachine` in Core.

### P14. ComputerDetailView actions

- **State:** `reconnecting`/`reconnectResult` :11-12, `disconnecting`/`disconnected` :13-14, `error`/`revokeFailed` :16/:70, `relayTest` enum :28-29.
- **Issues:**
  - *Suspected:* `let computer` (pushed at AccountsView:46) goes stale after Pair again. Reconnect (:239) and remove (:251) then use the old key while `testRelay` uses `current` (:65), so a revoke is refused and Forget leaves an orphan.
  - The 2 s auto-clear (:242-243) can wipe a newer result.
- **Recommendation (S):** read `current` everywhere.

### P15. Host-mirrored strings and dead code

- See cross-cutting finding 1 for the strings.
- `DelegationOutbox` (Delegation.swift:39-171) has a pending/sent/failed lifecycle that only Tests reference.
- **Recommendation (M):** a `HostContract` module (see cross-cutting finding 1). Delete or wire up the delegation outbox.

### P16. Voice chat session

- **State:**
  - `VoiceChatMachine` (Voice.swift:179-257) is explicit.
  - The session around it is not: `listening`, `listenGeneration`, `speakingID/Text`, `ticker`, `failures`, `problem` (VoiceChatSession.swift:19-36), plus the global ReadAloud hooks (:74-89, :110-115).
  - The chat holds `voiceChat` (MemberChatView:85, :617, :624).
- **Bugs:**
  - *Confirmed: "Thinking…" has no exit.*
    - Only a reply leaves `.thinking` (Voice.swift:227). `bargeIn` needs `.speaking` (:243), and replies arrive only for completed turns (MemberChatView:602-606).
    - So a failed turn, an offline member (fixture "Ana", fixture-host:231) or a silent send refusal (:648, :651) leaves it stuck.
  - *Confirmed:* a reply that arrives during speaking is marked spoken before the phase guard and lost (:231-233).
  - *Confirmed:* the listener can die (3 failures :176, or a start error :186-191) while the phase still reads listening.
  - *Confirmed:* `end()` on background or interruption (:47-53), or a failed `begin()` (:69), leaves `voiceChat` non-nil. The bar reads "Call ended" and the menu stays disabled (:478).
- **Severity:** user-visible.
- **Recommendation (M):**
  - Add `sendFailed`, `turnFailed` and `listenerDied` events and a thinking timeout to the machine.
  - Queue replies that arrive during speaking.
  - Derive `voiceChat == nil` from `ended`.

### P17. Read aloud and Kale engine

- **State:**
  - ReadAloud `reading` :15, `problem` :17, `generation/requestID/firstSoundMs/streamDone/releaseWhenIdle/idleTimer` :41-49
  - KaleEngine `webView/pageReady/isPageReady/loading` :26-29
  - PCMPlayer `generation/scheduled/played/levelTap/sharedSession` :20-29
- **Bugs:**
  - *Confirmed:* `fail()` calls `stop()`, which fires `onEnded` (:163) before `problem` is set (:211-215). Voice chat therefore reads nil (VoiceChatSession:86).
  - There is no timeout in preparing (:146).
  - *Suspected:* read-aloud ends dictation. Replies are spoken without checking dictation (MemberChatView:563, GroupChatView:248), and `PCMPlayer.start` sets `.playback` (:46-48), which interrupts it (SpeechDictation:45-49, :120-123).
- **Recommendation (M):**
  - A `ReaderState` enum.
  - Set `problem` before `onEnded`.
  - A watchdog on preparing.
  - One app-wide audio-session owner.

### P18. Dictation

- **State:** SpeechDictation `phase` :27 (:63, :85, :87, :90, :100, :114), `generation` :37; AppleRecognizer `ownsSession` :97 (:122, :256), `tapInstalled`.
- **Issues:**
  - *Suspected:* the throw at LiveRecognizer:127 comes after `setActive` (:120-122) with no teardown, so other audio stays ducked.
  - `.failed` survives `stop` (:100).
- **Effort:** S.

### P19. Tab bar preferences

- **State:** TabBar.swift `tabs/showsComputer/membersMode/pinned` :60-64, stored via `@AppStorage` (SquadRootView:64, TabBarSettingsView:8, ShellTabBar:547); `ShellChrome.hiddenBy` (ShellTabBar:14-17).
- **Mutations:** membersMode :156, Settings:41; pinned :155, :160, Settings:130, ShellTabBar:553, :556, SquadRootView:237-238.
- **Bugs:**
  - *Confirmed, re-read: Off reverts to Pinned.*
    - `init` replays stored pins with `for id in pinned { _ = pin(id) }` (:70), and `pin()` does `if membersMode == .off { membersMode = .pinned }` (:156).
    - `init?(rawValue:)` goes through that init (:214-216), and `@AppStorage` re-decodes on read, so choosing Off with any pin snaps back.
    - The round-trip test (TabBarTests:14-26) has no Off-with-pins case.
  - *Confirmed:* pins are never pruned when a member or computer goes. `canPinMore` counts them (:136), and Settings lists only live routes (:57), so orphan pins fill the limit invisibly.
- **Severity:** user-visible.
- **Recommendation (S):** decode without side effects (assign `pinned` directly), prune orphans on route change, and test Off with pins.

### P20. Group chat send

- **State:** GroupChatView `pending` :34 (:106, :260, :283), `sending` :35 (:273, :275), `sendError` :36, `skipped` :37.
- **Issues:**
  - *Confirmed:* a message from an earlier pairing is skipped with `try?` (:105) and later overwritten by submit (:257), with no Discard or Send again choice.
  - A loaded pending message never auto-sends.
  - `reconnecting` is hard-coded false (:181).
  - Statuses are raw strings (:243, :320).
- **Recommendation (S):** share P10's send machine and the contract status enum.

### P21. Conversation refresh and polling

- **State:** `refresh()` (MemberChatView:555-580) has four unordered callers (:221, :505, :551, :690). `turns =` (:573) keeps whichever reply lands last.
- **Issue (suspected):** a late reply after the relay fallback (ADR-0005) rolls a turn back, and the next poll re-speaks it (:602-606; ReadAloud:129). `loadError` clears only on success.
- **Recommendation (M):** a request generation token, and pause polling on hidden tabs.

### P22. Marketplace browse and add

- **State:** MarketplaceModel `home/homeLoad` :43, :46, :49-52, :58, `computerID` :57, detail request :559, :572, `sending`, `addError`.
- **Issues (suspected):**
  - There is no computer check after the await (:48-50, :56-59), and a cancelled `.task(id:)` can leave `.failed("cancelled")`.
  - The target is "first connected" and drifts (:29-31), so Add can go to a different computer than the one shown (:71 vs :101-105).
  - There is no stable requestID (MobileClient:164), so a retry can add twice.
  - Unknown add states decode as `requested` (Marketplace.swift:141), and `follow()` then polls forever (:565-577). The fixture auto-completes in 3 s (fixture-host:355), so this path is never exercised.
- **Severity:** user-visible, duplicates.
- **Recommendation (M):** pin the browsing computer, add a generation guard, keep one requestID per decision, and add `declined`/`expired` to the contract.

### P23. Publish

- **State:** PublishViews `context`, `preview` (:139), `draft` (:128-129, :138), `publishError` (:141, :146, :149), `publishing`, `result` (:148).
- **Issues:**
  - *Confirmed:* a preview error is never cleared (:141, shown :101).
  - The description is not in `previewKey` (:54) or the preview params (Publishing.swift:187-193), yet the host scans it (fixture-host:395). The gate can pass on a stale preview.
  - There is no stable receipt on retry (:20-23).
- **Recommendation (S):** a `PreviewState` keyed by `previewKey`, separate preview and publish errors, and a stable requestID.

### P24. Profile edit and rebase

- **State:** MemberProfileView outer `profile` :18, `loadError` :19; editor `profile/draft/saving/error/notice/clashes` :243-248; `ProfileDraft.rebase` (Profiles.swift:160-177).
- **Bugs:**
  - *Confirmed:* `clashes` is replaced on each rebase (:453, :473), so a second stale error drops an unresolved clash and Save sends "mine" unasked.
  - *Confirmed:* `profile = try? …` (:120) gives nil with an empty `loadError`, which is an endless spinner.
  - *Suspected:* `member.update` has no receipt, so a retry after a lost reply reports your own edit as the computer's (:474-477).
- **Effort:** S-M.

### P25. Fixture host test state

- **State:** `Scripts/fixture-host.mjs`:
  - `offline` :672 (:690), `approvalMode` :675 (:700), `fixtureReadOnly` :190 (:733)
  - devices cleared at :737; member, group and picture mutations :447, :468-475, :494, :711, :716, :727
  - pairing booleans :164, transitions :193-212, :632-641, :702-706, :770
- **Issues (confirmed):** there is no `/fixture/reset`, and tests restore toggles only on success, which is the `65ad72c` class:
  - PairingTourTests:67→78 holds approval with no teardown;
  - AccessibilityAuditTests:57-62;
  - PairingTourTests:93 forgets devices;
  - VoiceChangeTests leaves Magnus set, so a rerun passes vacuously.
- **Simulation gaps:**
  - timers keep running while offline;
  - an offline member's turn stays queued forever (:231);
  - presence is static;
  - there are no failed turns, expired cards, failed adds or fallback end;
  - only ok receipts are stored (:661).
- **Severity:** flaky tests and blind spots.
- **Recommendation (S-M):** `/fixture/reset` plus a shared `tearDown`, and scenario endpoints for each failure state above.

### P26. Clipboard offer

- **State:** ClipboardSuggestion `hint` :50 (:78, :81, :87, :93) and the persisted offer (:57-58, :64-73).
- **Issue (suspected):** a dismiss during the await is undone (:79-81).
- **Recommendation (S):** re-check `shouldOffer` after the await.

---

## Squad desktop: frontend and Tauri (16)

Paths are relative to `autohandSWE/`.

### D1. Ownership boot

- **State:**
  - `src/components/account/OwnershipBootstrap.jsx`: `context`, `error`, `owners`, `restarting` (19-22).
  - Closure flags in one effect (26): `sequence`, `reloading`, `leaving`, `checking`, `hydrating`, `hydrated`, plus `mounted.current`.
  - `context.state` is a server string: verifying, ready, loading, load_error, changing, draining, closed, blocked, signed_out, expired_native or awaiting_restart.
- **Mutations:**
  - `setContext` 29, 48, 62, 93, 98, 102.
  - `leave()` (27-44), called from 50, 108, 116, 117 and the `squad:ownership-invalidated` event (122).
  - Drivers: a 1 s `setInterval(load)` (119), the EventSource (115-117), focus/pageshow (120-121). `location.replace` runs at 43 and 144.

```mermaid
stateDiagram-v2
  [*] --> verifying
  verifying --> loading: hydrate
  loading --> ready
  loading --> load_error
  ready --> changing: generation/storageKey/state change
  ready --> changing: ONE poll error or SSE onerror (bug)
  changing --> [*]: next answer -> location.replace('/squad')
```

- **Bug (confirmed, re-read):**
  - `catch (failure) { … if (mounted.current) leave(); … }` (108) and `events.onerror = () => { if (mounted.current) leave(); … }` (117).
  - `leave()` sets `leaving = true` and `setContext({state:'changing'})`, which unmounts App.
  - On the next successful answer, `apply` sees `leaving` and calls `leave(next)`, which does `window.location.replace(route)` (40-43). The route is lost, and in-flight `/api/chat/stream` requests die.
  - ADR-0123 says a transient outage "shows one quiet line and recovers without a reload". This also makes App's own reachability handling (D3) unreachable.
  - Verify live by killing the bridge with a chat open.
- **Severity:** user-visible.
- **Recommendation (M):**
  - A reducer with an explicit `away` state that keeps children mounted.
  - Only a successful answer with a changed generation, storageKey or state goes to `changing`.
  - A table test that one failed poll keeps `ready`.

### D2. In-app boot, sign-in, setup and onboarding

- **State:**
  - `src/App.jsx`: `runtime` 4677, `bridgeAnswered` 4662, `setupSnapshot`/`setupError` 4734-4735.
  - `onboardingState` 4733 (localStorage, normalised 2560-2575), `channelsBridgeReady` 4658, `loginRequestStatus` 4747.
  - SignInGate.jsx: `flow`, `busy`, `error`, `notice`, `starting`, and the `generation`/`mutation` refs (58-68).
- **Mutations:**
  - `setRuntime` 6026, 6034-6037, 6047.
  - `refreshRuntime` callers 6045, 6522, 7145, 7281, 10249, 10531.
  - `refreshSetup` runs only at mount (4746) and from Retry (10548).
  - `setOnboardingState` 4741, 7261.
  - Redirect effect 4955-4972; gates at 10240, 10256/10260, 10843.
- **Phases:** unanswered → signed_out | signed_in → setup_unknown → new/preparing → onboarding → ready. These are recomputed from about six values on every render and never named. The `3559bfa` spec race (Squad news lands 3.4-5.9 s after open) is a symptom.
- **Bugs:**
  - *Confirmed:* "Reading your squad…" (10843) waits on `!channelsBridgeReady || !setupSnapshot`, and setup is never retried. On `setupError`, the "/" redirect (4964) decides onboarding from localStorage alone.
  - *Confirmed:* on a cold boot with the bridge down, SignInGate's mount calls `resetSignIn` → `cancelLogin` (77) and shows "Could not cancel sign-in. Try again." (158).
  - *Suspected:* `bridgeUnavailable` (6035) is re-read only on the presence away→back edge (6522).
  - The sign-in poll (114-131) has no deadline.
- **Recommendation (M-L):** a pure `bootPhase()` enum that every gate reads, setup retry with backoff, and a SignInGate reducer.

### D3. Bridge reachability, presence and orphan recovery

- **State:**
  - `presenceMap` 6255, `bridgeReachable` 6256 (set 6501, 6508)
  - `bridgeAwayMs`/`bridgeAwaySinceRef` 6518-6519, `remoteByMember` 6258
  - `chatMembersRef` 4579 (7975, 8184-8185), `channelStreamsRef` 4581
  - Poll 6511-6515 (10 s, or 2 s while away; bridge-status.js 10-15); away/back effect 6520-6533; `recoverOrphanedChats` 6505
  - `presenceFor` (presence-states.js:67) is pure and gated.
- **Bugs:**
  - *Confirmed (same class as calibration bug #2):* ChannelsPage builds `presenceItems = presenceFromMessages(channelMessages, agents)` (11505, rendered 12047) from message status alone, up to 30 min stale. "X is typing" stays up while the dots read Unknown.
  - *Confirmed:* `presence={chatSending ? {state:"working"} : entryForPresence(agent)}` (15627, 15639, 14611) overrides Unknown.
  - *Suspected:* Quick Chat streams aren't in the main window's `chatMembersRef`, so a cold start longer than the 20 s grace marks a live Quick Chat reply as interrupted.
- **Recommendation (S-M):** gate the typing line through `presenceFor`, and keep one App-level turn store shared over the existing BroadcastChannel.

### D4. DM chat turn lifecycle

- **State:**
  - `messagesByAgent` rows: status `loading|complete|error|stopped`, plus `superseded`, `interrupted`, `declined`, `goalId`, `permissionDecisions`, `questionAnswers`.
  - `sendChat` locals (7868-8193): `streamedAnswer`, `liveTrace`, `liveEvents`, `streamError`, `completed`, `finalResult`.
  - Conversation-local: `chatSendingByAgent` 14495, `chatSendingRef` 14501, `activeChatControllerRef` 14502, `pendingSteerRef` 14968.
- **Mutations:**
  - Messages: 7903, 7904, 7910, 7922, 7993, 7999, 8003, 8014, 8021, 8026, 8030, 8046, 8089, 8134, 8163.
  - Also `mergeTranscript` 7745, `reconcileGoalMessages` 6550, BroadcastChannel 4625-4629, 15471, 15477, 15485, 15492, 15501, 6372.
  - Sending flag via `setActiveChatSending` 14933 (15016, 15053, 15081, 15091, 15102). Aborts at 14983, 15125, 15151.

```mermaid
stateDiagram-v2
  [*] --> drafting
  drafting --> queued: Enter while sending
  drafting --> loading: send
  loading --> awaiting_permission
  awaiting_permission --> loading
  loading --> complete
  loading --> error
  loading --> stopped
  stopped --> loading: pending steer
  error --> loading: retry
```

- **Bugs:**
  - *Confirmed:* `<Conversation>` (10847) unmounts on channels, settings or mission control while `sendChat` streams on in App. On return `chatSending` is false (14521), so there is no Stop and the stream can't be aborted.
  - *Confirmed path:* in that state Enter goes to `sendPromptNow` instead of queueing (15354-15358). `sendChat` blocks only receivers (7879), so a double turn relies on the bridge answering `queued`.
  - *Confirmed:* DM streams have no client time limit, while the channel path has `CHAT_STREAM_CEILING_MS` (8467).
  - *Confirmed:* `steerNow` does `runQueueAction("stop").then(send)` (14975), and `runQueueAction` returns null on failure, so it sends anyway.
  - *Suspected:* `decidePermission` spreads the render-time message (15485, also 15471/15477), so a quick second answer drops the first.
  - *Confirmed:* member-goals.js:21 projects paused or blocked goals to `complete`, and auto read-aloud treats that as finished.
  - *Latent:* `streamError` is not reset on `fallback` (7997, and 8473 on the channel path). It is masked today because `fallback-router.mjs:99` drops attempt errors.
- **Severity:** user-visible, most-used surface.
- **Recommendation (L):**
  - An App-level turn store plus a pure `turnReducer(state, streamEvent)`.
  - Functional message patches.
  - Table tests over recorded event sequences.

### D5. Channel replies, sync and reload (#86, #87, ADR-0289)

- **State:** `messagesByChannel`, `channels`, `channelThreads`, `channelsBridgeReady`, sync refs (5383-5385), `channelStreamsRef`, `agentChannelActions`, `channelOperationError`, `cancelChannelLoadRef`.
- **Mutations:**
  - Reload (6116-6212) from mount 6227, a 750 ms interval 6216, SSE 6439-6447, 6222, 8078, 8515, 5900, 8658, 7313.
  - Sync (5393-5420), debounced 400 ms (1389) and batched at 6 MiB (1390-1401). The synced map is also written at 6183 and 5406.
  - Reply writes: 8215, 8475, 8479, 8491, 8504, 8523, 8548, 8570, 8588.
- **Bugs:**
  - *Confirmed:* the 750 ms reload has no in-flight guard, and the cancelled flag is captured at call start (6117).
  - *Confirmed:* a failed sync is never retried (5412-5416). The bridge copy that the daemon and phone read stays stale until the next unrelated change.
  - *Confirmed:* the fallback patch at 8475 has no `updatedAt`, so it never syncs.
  - *Suspected:* `channelStreamsRef.add` (8394) and the awaits at 8399/8407 sit before the `try` (8468). A throw there leaves the reply typing forever, and run settling skips it (6680).
  - *Suspected:* git bind, unbind and PR writes (11404-11468) land after an await with no channel-id check.
- **Recommendation (M):**
  - A sync machine with states idle, scheduled, sending and failed (failed retries with backoff).
  - A single-flight reload with a dirty flag.
  - Move the awaits inside the `try`.

### D6. Updates (UI, bridge lock)

- **State:**
  - App.jsx `updates`, `updatesChecking`, `updatesError`, `updatesUpgrading`, `updatesUpgradeResult` (4759-4763), `updatesOperationRef` 4778, `updateScreen` 4799.
  - Phases come from the bridge (`UPDATE_BUSY_PHASES`, update-status.js:3-10).
  - Server side: `update-flow.mjs` ACTIVE 16-23 (reset on load 79-87, good), with two writers (publish 48-61; update-helper.mjs:61, :75). The install lock is at server.mjs:532/543/9861/9877/9879.
- **Bugs:**
  - *Confirmed:* one error string is shared by check, install, quit and open-releases.
    - The 5-minute auto-check (4836-4842) clears it (4767) and erases "Squad could not close" (4810).
    - UpdateScreen.jsx:37 then sees no error with phase `installing` and shows "Installing…" forever.
  - *Confirmed:* checks are not single-flight.
  - *Suspected:* the install lock is cleared only when `/progress` is polled (284-298, 9861). If nothing polls, chats are refused with 503 (8258, 1053).
- **Recommendation (S-M):** an error slot per operation, or an update reducer; derive `installing` from the persisted phase; a table test for installing + quit error + auto-check.

### D7. Handoffs and tasks

- **State:** task status `pending|running|blocked|completed|failed|cancelled`; handoff status `pending|accepted|failed|completed|cancelled|rerouted`, plus `waitingForChildren`, `ownReply`, `attempt`; `handoffRetriesRef`.
- **Writers:**
  - 7493, 7796, 9831, 9888
  - `cancelHandoff` 9937-9975, `markHandoffFailed` 9977-10013, `retryHandoff` 10015-10057, `recordCollaborationResult` 10070+
  - the runs effect 6697-6780; chat-recovery.js:37, :66
- **Bugs:**
  - *Confirmed:* cancel doesn't abort the receiver, and the late result overwrites the status unconditionally (`status: hasError ? "failed" : "completed"`, 10103). The task can flip to completed (10106).
  - *Suspected:* the runs effect sets status (6768) without a terminal check.
- **Recommendation (M):** one `transitionHandoff` with an allowed-from table, and cancel aborts the receiver.

### D8. Team build

- **State:** `teamBuilds` (5771, persisted 5774), with status `preparing|finishing|failed|bridge-failed|interrupted|ready`; `resumeBuilds` (team-builder.js:486).
- **Writers:** 5789-5796, 5808, `runTeamBuild` 5817-5911, 5933, 8664-8666, Retry 10594.
- **Bugs:**
  - *Confirmed:* `addTeam` fires `void runTeamBuild` (5934). `addFromMarketplace` (5737-5752) then writes the import receipt, tells the phone "Added", and the dialog records `marketplace_add_succeeded` (MarketplaceDialog.jsx:574). All of this happens before any member exists, with no rollback.
  - `runTeamBuild` has no re-entrancy guard.
  - *Suspected:* Quick Chat's `resumeBuilds` marks an in-flight build interrupted and persists it.
- **Severity:** user-visible, wrong telemetry.
- **Recommendation (M):** settle on the build's terminal transition, single-flight per build, and only the primary window persists.

### D9. Phone pairing UI

- **State:** onboarding/PhoneStep.jsx `status`, `offer`, `phase` (`intro|preparing|offer|expired|paired`), `error`, `busy`, `paired` (39-44); a 2 s poll in `offer` (55-67); `waitForRoute` (69-79).
- **Bugs:**
  - *Confirmed:* Cancel resets local state only (164). The offer stays live on the bridge, and a later scan creates an approval no UI shows.
  - *Confirmed:* phone connections are enabled (86) and not restored if pairing fails.
  - *Suspected:* closing during `waitForRoute` can still POST a pair.
- **Recommendation (S):** a reducer, revoke the offer on cancel and close, and an AbortSignal.

### D10. Phone-originated decisions

- **State:** `mobileTeamDecisionsRef` 6365, `mobileMarketplaceRef` 6391, `phoneAddRef` 6392 (5719, 5747, 6404, 10656); SSE handler 6444.
- **Bugs (confirmed):**
  - A second confirm-required request is skipped (6401) and never re-checked.
  - There is no single-flight.
  - The event stream is rebuilt (6431-6452) with no catch-up read.
- **Recommendation (S):** a FIFO re-checked on settle, and a catch-up read on reconnect.

### D11. Runs polling

- **State:** `setRuns` at 6675 and 6684, driven by a 1.8 s `setInterval` (6690).
- **Issues (confirmed):** the polls overlap and can land out of order, and an error clears the list to `[]` (6684).
- **Recommendation (S):** a single-flight poll that keeps the last good result.

### D12. Dictation (web)

- *Suspected:* an aborted recogniser's `onend` still calls `setState("idle")` and `onText(final, "")` (voice-input.js:134-137), so abort-then-start writes the old text into the new session.
- **Recommendation (S):** gate the handlers on the session id.

### D13. Cross-window state (main window and Quick Chat)

- *Confirmed:* both windows run the full App and persist channels, threads, messages, tasks, teamBuilds, folderRequests, reads and memory inbox (5141-5151, 5312-5322, 5422, 4598, 5774).
- Only agents (4630), DM messages (4621) and appearance (4704) are synced, so last writer wins. Both windows also poll.
- **Recommendation (M):** a primary-window role.

### D14. Tauri boot, deep links and tray

- **State:** src-tauri/src/main.rs `app_url`, `pending_link_route`, `tray_refreshing`, `usage_refreshing`, `usage_refresh_requested` (70-94).
- **Bugs:**
  - *Confirmed:* `app_url` is set (260) before the pending route is taken (263) and before navigate (269). A link arriving in between is evaluated into the loading page (1494, 1110-1116) and lost.
  - *Confirmed:* a boot `Err` calls `exit(1)` with no dialog (284-287).
  - *Suspected:* a worker panic leaves `tray_refreshing` stuck (1258-1462).
- **Recommendation (S):** reorder those steps, a `BootState` enum under one mutex, and RAII guards.

### D15. Tauri swap journal

- *Confirmed:* update_transaction.rs writes journal phases (45-71) but nothing reads them. A crash between the moves at 51 and 57 leaves no installed app and no recovery.
- **Severity:** rare data loss.
- **Recommendation (S-M):** a recovery pass on next launch.

### D16. Marketplace dialog

- **State:** the list is ticket-guarded. The receipts and categories fetches (MarketplaceDialog.jsx:122, :154) are not.
- **Issue:** `add()` guards double-submit only through `disabled`.
- **Severity:** maintainability.
- **Effort:** S.

---

## Squad desktop: server, daemon, API (16)

### D17. Member run lifecycle

- **State:** server.mjs run objects: `status`, `exitCode`, `finishedAt`, `finishedEventAt`, `abortController`, `process`, `sdk`, `launch`, `retryItemId`, `autoRetryAt`, `retriedAt`, `interrupted`, `restored`.
- **Mutations:** five copies of the finish logic:
  - created `running` at 7906 (external), 8055 (CLI/SDK), 8385 (`beginChatRun`)
  - `stopRun` 4808 (emits 4836)
  - SDK 7211/7220; CLI 7259, 7278, 7281; external 7937, 7947
  - `finishChatRun` 8497/8506
  - restore history.mjs:119 (`interrupted`)
  - retry fields queues.route.mjs:105, 113, 127; server.mjs:8523
- **Vocabulary:** see cross-cutting finding 2.

```mermaid
stateDiagram-v2
  [*] --> running
  running --> completed
  running --> failed
  running --> stopped: stopRun (4808)
  running --> interrupted: restore (history.mjs:119)
  stopped --> completed: late result (8478 -> 8497), illegal
  stopped --> failed: late result, illegal
```

- **Bugs:**
  - *Confirmed path, re-read:* `const stoppedAlready = run.status === "stopped"; if (!stoppedAlready && !isLiveRun(run)) return;` (8478-8479) deliberately lets a stopped run through.
    - `run.status = result.declined ? "stopped" : gaveUp ? "failed" : "completed";` (8497) then overwrites it.
    - `stopRun` already emitted `stopped` (4836), and `emitRunFinished` dedupes on `finishedEventAt` (166-168), so routines, notifications and the phone recorded `stopped` while run history says `completed`.
    - The no-fallback path (`fallback-router.mjs:48`) never checks the abort signal.
  - *Confirmed:* `retryable: … (!run.retryItemId || Boolean(run.autoRetryAt))` (4785) stays true after the auto retry ran, so `retryRun` refuses with 409 "already retried" (queues.route.mjs:108).
  - *Confirmed drift:* the `rejected` count is always 0, and `launching` is live in the bridge but not in the daemon.
- **Severity:** user-visible drift.
- **Recommendation (M):**
  - A shared `run-status.js`, with a test that diffs it against the Rust list.
  - One `finishRun` that refuses exits from terminal states and keeps a late reply as `run.lateReply`.
  - Transition-table tests.

### D18. Phone receipt store

- **State:** server/mobile/service.mjs `state.receipts[peerID:requestID] = {hash, acceptedAt, reply?}`, kept in mobile-devices.json.
- **Mutations:** 101-103 (accepted), 105-107 (reply). Nothing deletes receipts: device removal (79/150) keeps them.
- **States:** absent → accepted → answered. A throw or crash leaves a request accepted forever.
- **Bugs (confirmed, re-read):**
  - `execute` (104) throws, the catch (109) returns `{ok:false}`, and the receipt keeps no reply.
  - Every retry then hits `if (!previous.reply) throw Error('Delivery was interrupted and is unconfirmed…')` (97) instead of the real error. ADR-0211 reserves that line for intents interrupted without a result.
  - This affects every receipted command: message, delegate, group.message, card.act, marketplace.add/publish/unpublish. A publish `409 version_conflict` poisons that request ID.
  - This is the computer-side twin of `946fc1f`: a transient failure treated as final.
  - `if (Object.keys(state.receipts).length >= 10000) throw` (100), with no pruning. After 10,000 receipted commands, every receipted command fails.
  - *Suspected perf:* `structuredClone` plus a full file rewrite twice per command (101-107).
- **Severity:** user-visible, eventual outage.
- **Recommendation (S):**
  - `accepted|answered|failed` receipts, with failures replayed.
  - Expiry (for example 7 days) and pruning.
  - A separate file from device keys.

### D19. Permission requests and questions

- **State:**
  - server/permission-approvals.mjs `pending` Map and `acknowledged` (53, 81, 105), `replyAllows` (58).
  - questions.mjs `pending`/`streams` (39-40), timer (78).
- **Mutations:** 94, 105, 134, 135, 148/151; questions 71, 108.
- **Bugs:**
  - *Confirmed, re-read:* `this.pending.delete(pending.requestId)` (134) and the `replyAllows` add (135) run before `await pending.sdk.permissionResponse(…)` (137).
    - On failure the route returns 502 (139), and any retry gets 410 "no longer waiting".
    - The engine keeps waiting for a decision. The other lane reported a 1 h CLI wait; that limit was not checked here.
  - *Suspected:* an ack failure (106-108) makes the CLI deny at 30 s, while the desktop and phone cards still accept Allow and show "Allowed once" (cards.mjs:62, adapter.mjs:150-158).
  - *Confirmed:* member-management consent uses `waitMs: 15_000` (member-management.mjs:32) inside a 24 s AbortSignal started before the question (9-11). An abort mid-request can leave a change applied but reported as "Not applied".
- **Severity:** hang.
- **Recommendation (S):** delete only after the engine accepts; `acknowledged` + `expiresAt`, with an "expired" state the cards show.

### D20. Member queue

- **State:** server/queues/store.mjs `QUEUE_STATUSES` :15; `transition()` 239-243 is a bare `Object.assign`.
- **Mutations:**
  - store 72-76 (restart running→failed), 86-90, 158, 208, 216, 226
  - dispatcher 113, 117-129, 144, 151-153, 159, 164, 174, 180, 184, 186-192
- **Bugs:**
  - *Confirmed, re-read:* `status: item.status === "done" ? "completed" : "failed"` (dispatcher.mjs:199) means a user-cancelled item notifies "X could not reply" (notify/policy.mjs:40/196), and Telegram always notifies failed.
  - *Confirmed:* there is no prune (only the rollback at 167). Save clones every item (99) on every progress event (153), which is the #87 shape.
  - *Suspected:* an item can be marked done (164) while the same turn's run failed through `engineGaveUp` (server.mjs:8496-8497).
- **Recommendation (S):** an allowed-from table in `transition()`, cancelled→`stopped` in `chat.finished`, and pruning of finished items.

### D21. Team relay sync

- **State:** server/relay/sync.mjs 111-126. The `pushed` and `remote` maps are memory-only.
- **Mutations:** `applyRemote` 206-225; push 263, 270-271; open 351-354, 359-366, 373-376; disconnect 389-395; connect 405-416.
- **Bugs:**
  - *Confirmed:* after a restart, pull fetches only `since=cursor` (239). Older messages count as "not pushed" (256-257) and are re-POSTed one by one (267-273). This is the #87 shape on a different path.
  - *Suspected, strong:* there is no per-message error handling (269) under relay/server.mjs:42 `MAX_BODY_BYTES` 2 MiB. Traces reach MBs (ADR-0289), so one oversized message fails every `channels.changed` (relay.route.mjs:81-83) at the same point and blocks everything behind it.
  - *Perf:* each push reconciles up to 4,000 records through `mutateChannelsState` (251-253; channels-store.mjs:85-88).
- **Recommendation (M):** a persisted per-message watermark, skip-and-mark for oversized messages, and coalesced pushes.

### D22. Daemon admission

- **State:**
  - daemon/src/daemon.rs `accepting_work: AtomicBool` and `update_admission: Mutex<Option>` (267-268).
  - ownership_activity.rs `{operation, active, uncertain_cleanup, stopping}` (7-12).
- **Mutations:** daemon.rs:337, 825, 855-856, 1050, 1060 (900 s auto-release), 1769, 1814; gate at 42, 63, 80, 86.
- **States:** Accepting, PausedForUpdate (timer 1057-1062), Draining, Drained, UncertainCleanup (terminal until restart), Stopping.
- **Bugs:**
  - *Confirmed:* drain sets `operation` (42), and its 30 s deadline returns 503 (841) but keeps the operation held. Resume refuses while `active != 0` (58).
  - If the owner dies, `begin` refuses (27), and `bridge_action` skips while `!accepting_work` (1493). The supervisor never restarts a dead bridge.
  - The two flags are synced by hand (855-856, 1060, 1590).
- **Severity:** outage until restart.
- **Recommendation (M):** one `Admission` enum with leases and expiry, deriving `accepting_work` from it.

### D23. Phone pairing (host side)

- **State:**
  - server/mobile/service.mjs `offer`, `claim`, `approved`, `rejected` (23), lazy `freshOffer` (24).
  - Mutations 73, 123-124, 135, 139, 152, plus controller.mjs:176 (`service.reject()` on every configure) and 205-206.
  - services/squad-api mobile-relay.ts.
- **Bugs:**
  - *Confirmed:* configure silently kills an in-progress pairing (176).
  - Reject is allowed after approve (139).
  - After a reject the offer key is still accepted by `handle()`.
  - Expired relay capability rows are never deleted (mobile-relay.ts:46).
  - The configure catch restores the previous routes while the file already says next (175-176).
- **Recommendation (S):** a `PairState` enum shared with the phone (P3), and offer withdraw on cancel from either side (D9, P3).

### D24. Phone cards (team and marketplace decisions)

- **State:** team cards go requested/declined → claimed → done/failed; marketplace add is the same; permission cards go seen → done/declined/expired (expired is also derived at adapter.mjs:94).
- **Mutations:** adapter.mjs:88, 124, 154, 157, 182-183, 448, 456; marketplace.mjs:168, 283, 290; cards.mjs:38-48 (LRU 2,000).
- **Bugs:**
  - *Suspected:* the claim lease (120 s or 30 min, adapter.mjs:446, marketplace.mjs:282) has no outcome record. A crash after create but before settle leads to a re-claim that creates again, and no idempotency key reaches member creation.
  - `requested` never expires, and the LRU can evict non-terminal cards.
- **Recommendation (M):** receipt-ID idempotency, `expiresAt`, and exempt non-terminal cards from the LRU.

### D25. Phone status mirroring

- **State:** server/mobile/adapter.mjs `messageStatus` groups (27), raw turn status (263), Inbox filter (133), raw delegate status (283) vs the tasks mapping (290), run error→failed (140), listing status (marketplace.mjs:92).
- **Bugs (confirmed):**
  - The Inbox filters for `blocked`/`error`, which runs never take, and `interrupted` is excluded, so the phone never sees a reply killed by a restart.
  - Delegate sends raw `open`/`doing`; the iOS impact is suspected (P15).
- **Recommendation (S):** `toPhoneStatus(kind, status)` plus the shared contract test (cross-cutting finding 1).

### D26. Phone relay link

- **State:** server/mobile/relay.mjs 14-21.
  - `connected` = socket open && `leaseUntil > now` && `now - lastPong <= 45 s` (145).
  - Mutated from three timers: 67-71, 80, 89, 103, 114, 116, 126, 136-137, 160-161.
- **Issues:**
  - Signed-out retries forever and is shown as "reconnecting".
  - *Suspected:* the relay Durable Object returns 504 after 25 s (mobile-relay.ts:109) while the host is still executing, and the host serialises all phones' packets (service.mjs:25, 158; cap 16 at 156). A slow snapshot (adapter.mjs:218) or a publish starves the others. Their receipted retries then hit D18.
- **Recommendation (M):** a `RelayLink` enum with a reason, and serialisation per device.

### D27. Member busy and availability

- **State:** server.mjs:1000-1050 and members/availability.mjs: 8 sources. `isMemberWorking` (1004-1012) and `projectObserverRuntimeState` (1026-1050) disagree.
- **Bugs:**
  - *Suspected, strong:* the observer reads raw daemon runs (1029, 1032), while the daemon projects stale records only on read (daemon.rs:2602-2620). A killed daemon leaves `running` (2417), so the member reads busy forever.
  - `web-status.json` has no age check (1028, 1042), while the daemon allows 90 s (live_status.rs:6).
- **Recommendation (M):** one `memberActivity` enum, projected daemon reads, and an age check.

### D28. Marketplace listing (squad-api)

- **State:** services/squad-api/src/marketplace.ts listing `status` (DB CHECK, 0001_marketplace.sql:37).
- **Mutations:** 322, 407, 459, 477, 543, 618, 689-690.
- **Bugs (confirmed):**
  - TOCTOU: the hidden check runs at 446, and the UPDATE at 459 sets `status='published' WHERE id=? AND version=?` with no status guard. `adminPatch` (543) is unguarded against its own check (539).
  - Restore leaves reports open (only remove resolves them, 690), and auto-hide counts all open reports (319), so the next report re-hides the listing.
- **Recommendation (S):** guarded UPDATEs through `setListingStatus(from[], to)`, and resolve reports on restore.

### D29. Routine run

- **State:** routines store `RUN_STATUSES` (store.mjs:28-29).
- **Mutations:** routines.route.mjs:236, 253, 257, 303, 306, 330, 334, 352, 388, 414.
- **Issues:**
  - A run settles from `run.finished` (342-353), which D17 can contradict.
  - *Suspected:* if no event arrives, the run stays `running` and every later run is skipped (306).
- **Recommendation (S):** settle once the member run is no longer live.

### D30. Telegram remote access

- **State:** remote-access/pairing.mjs:94-101, 106, 113; bridge.mjs:103, 298, 302, 306-317, 488, 561.
- **Issues:**
  - *Suspected:* the offset advances per update (298) but is saved per batch (302), and `converse` is fire-and-forget (354), so a crash replays turns.
  - *Confirmed:* a wrong pairing code always rotates the code (106), with no limit.
- **Recommendation (S):** save the offset per update, and rate-limit code attempts.

### D31. Harness login

- *Confirmed:* `start` returns an existing running flow forever (harness/login.mjs:34-35), with no timeout. Cancel sends SIGTERM only (118-123). This is the ADR-0161 class.
- **Recommendation (S):** `expiresAt`, and let a new start supersede a stale flow.

### D32. SDK session pool

- **State:** sdk-sessions.mjs 72-85, booleans plus promises.
- **Issue:** eviction picks `!busy` sessions, including ones that are starting or have waiters (182, 191). Those are recovered via 121/124. Reset closes busy sessions (164-169).
- **Severity:** maintainability.
- **Recommendation (S):** an explicit enum with a waiter count.

---

## Recommended sequence

1. **This week, all small, mostly one-line causes:**
   - P10 queue stall
   - P19 tab bar decode
   - D18 receipt failure replay and pruning
   - D19 permission delete order
   - D20 cancelled→stopped and pruning
   - P1/D3 presence gating, with presence a required `MemberAvatar` argument
   - P4 refuse Keychain writes while unavailable

   Each lands with a transition-table test in `Tests/SquadMobileCoreTests` or `scripts/check-*.mjs`.
2. **The contract:**
   - `docs/host-contract.md` gets an enum schema: pair, turn, group delivery, task, card and add states.
   - Both repos test against one fixture file.
   - The desktop gets `run-status.js` mirrored in Rust.
   - This removes the root of P3, P15, P22, D17, D23 and D25.
3. **The two big reducers:**
   - D1 ownership boot (`away` keeps the app mounted)
   - D4 DM turn store
   - Then D2 `bootPhase()`, which should also retire the `3559bfa`-style timing waits in specs.
4. **Persisted sync watermarks:** D21 relay and D5 channel sync retry, finishing the ADR-0289 work.
5. **Leases:** D22 daemon admission, then D24 card claims.
6. **Test infrastructure:** `/fixture/reset` with a shared teardown, and failure scenarios in the fixture host (P25), so every machine above has its error exits exercised.

## What this research did not do

- Nothing was run. Findings marked *suspected* need a reproduction before a fix is sized.
- The D19 engine-side wait time was taken from one pass and not checked here.
- The phone line numbers are from `main`. The tab bar, picker, Inbox and chat-menu gating differs on `lane/chat-publish-finish`, and is cited as *lane* where that matters.
- `services/` other than squad-api, `daemon/` tray and analytics internals, and `server/connectors` were skimmed, not read in full. More machines may exist there.
- No product code, ADR, DESIGN.md or CHANGELOG was changed. Each fix above should carry its own ADR per the repo rules.
