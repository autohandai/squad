# ADR-0014: Fluid channel presence

Date: 2026-09-24 · Status: accepted

## Context

A channel message fans out to every member. Each member immediately produced a
placeholder row ("Iris is typing…", spinner) and a fixed "Iris: Working ●"
footer entry. With four members the stream showed four identical empty rows
until whole replies landed, which read as a queue rather than people
responding.

## Decision

- Placeholder rows are not rendered. A reply enters the stream when its first
  text arrives and streams from there; the loading record still exists in
  state so ordering, stop, and retry keep working.
- One presence line under the composer (`PresenceLine`) replaces the per-member
  footer. It groups active members by state derived from the loading message:
  **thinking** (no body yet), **typing** (body streaming), **running tools**
  (the last activity label names a tool). Copy follows natural-language
  grouping: "Iris is thinking…", "Iris and Noah are typing…", "Iris, Noah and
  2 others are thinking…". Stacked avatars precede the text; three dots
  animate with a 1.2 s cycle.
- The line renders nothing when nobody is active and reserves no height, so
  it never shifts layout when it appears.

## Consequences

- `ChannelStream` skips `status: "loading"` messages without a body. Everything
  else about message rendering is unchanged.
- `AgentStatusBar` is retired in channels; member chats keep their own header
  status.
- Member state is inferred from message fields, not from a new event stream;
  richer states (waiting for permission, blocked) can be added by extending
  the same derivation.

## Amendment, 2026-11-30: the line goes through reachability

From the implicit state machine review (finding D3, top ten #8). The member
dots go through `presenceFor`, which answers Unknown while the bridge is
unreachable, but the channel line was built by `presenceFromMessages` from
message status alone. A reply still marked loading kept "Iris is typing…" up
beside Unknown dots for up to `PRESENCE_STALE_MS` (30 minutes). The same
class as the phone's tab bar bug fixed in squad-mobile `7f6c665`.

`presenceFromMessages` now takes `{ bridgeReachable }` and returns nothing
while it is false, and ChannelsPage passes the presence context's value. The
direct-message header's `chatSending ? { state: "working" } : …` override
became `sendingPresence(entry, sending)`, which never overrides Unknown.
Both are checked in `check-members-presence.mjs`.

Left: a remote member's channel reply is still judged by this bridge's
reachability, not by its own machine's.

Evidence, 2026-11-30: with the `bridgeReachable` early return removed,
`check-members-presence.mjs` fails at "with the bridge unreachable nobody is
typing"; with `sendingPresence` overriding Unknown, at "a chat still sending
does not override Unknown". Both edits were reverted. Before the change the
check failed only on the missing export.
