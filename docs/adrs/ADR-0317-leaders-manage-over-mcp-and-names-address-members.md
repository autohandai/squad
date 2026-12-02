# ADR-0317: A leader manages the team over MCP, and a name addresses a member

Status: accepted, 2026-12-02. Amends ADR-0265 (Manage the team), ADR-0108
(channel responder rules) and ADR-0274 (the Permissions menu).

## Context

The owner sent five screenshots and four asks.

1. Chief of Staff, set to Act on its own with Manage the team on, called
   `squad_create_group_chat` for an "Autohand Writing Room". The call came
   back red: "Not applied: the person did not approve this operation", and
   under it "Asked you: Chief of Staff requests squad_create_group_chat …
   Options: Allow once · Deny — no answer".
2. "When I set an agent … as a leader in permissions, via MCP … manage team
   [is] not set … I can only do this via UI." Mara's Permissions menu shows
   the three switches (level, Manage the team, connectors).
3. "Group chats also limit to max 30."
4. "On a group chat if I don't tag or only use the name of the agent, others
   should reply, just the one with name similar. Right now everyone is
   acting." The screenshot is "what do you need Mara?" with "Rui, Noor and 1
   other are thinking…" under the composer.

What the code did, read on `main` at 709da4e:

- **Manage the team covered nine tools, not the group chat.**
  `MANAGE_TEAM_TOOLS` (src/lib/permission-policy.js) listed member creation
  and setup only. `squad_create_group_chat`, `squad_create_channel`, the
  routine tools and the other group-chat tools kept their own default,
  `ask`. `createSquadManagement` (server/team/member-management.mjs) read
  that per-tool rule, so a leader with the switch on still asked.
- **The question closed itself after 15 seconds.** The ask used
  `waitMs: 15_000` inside a 24 s operation budget. Any status other than
  "answered: Allow once" became "the person did not approve", so a question
  nobody saw in time read as a refusal. That is the screenshot's "no answer".
- **Channel creation read a mode frozen at save time.** `agent-channel-actions`
  stored `mode` (from `squad_create_channel`) on the member's access record
  and read that, not the member's current permissions.
- **No MCP tool set the menu's switches.** `set_member_abilities` exists for
  operator clients but takes raw capability and tool IDs, has no level, and
  is not offered to members. A leader had no way to give a member it created
  "Ask me first" or turn its Manage the team off.
- **Group chats were capped at 20** in `server/group-chats.mjs`, the
  composer's To: field and the shared MCP `ids()` schema.
- **A name without an @ was not an address.** `resolveChannelMentionTargets`
  and `resolveMentions` only read `@tokens`. With none, the channel's
  responder mode decided, and a group starts on Everyone.

A first reading that was wrong: ask 2 looked like "a member created over MCP
starts on Act on its own with connectors on". It does not. `createMember`
(server/routes/operator-members.route.mjs) saves `permissionMode:
"restricted"`, connectors blocked and rank-1 tool rules. Mara's menu showed
Act on its own because the owner set it there. The ask was the missing MCP
surface, and the screenshot was showing the switches it needs.

"fouthly" in the message is "fourthly": asks 3 and 4 are separate, a cap
of 30 and name routing.

## Decision

**Manage the team covers group chats, channels, routines and members'
permissions.** `MANAGE_TEAM_TOOLS` gains `squad_create_channel`,
`squad_create_group_chat`, `squad_convert_group_chat`,
`squad_delete_group_chat`, `squad_list_routines`, `squad_create_routine`,
`squad_update_routine` and the new `squad_set_member_permissions`. Whether
the switch is on is still read from the original nine
(`MANAGE_TEAM_CORE_TOOLS`), and `teamToolPolicy` answers allow for every
team tool when it is. Leaders switched on before this change (every Chief
of Staff, ADR-0265) get the new tools with no migration: their saved
`squad_create_group_chat: "ask"` is the old default and does not count as a
choice. A saved `block` still wins. Channel creation reads the live member
through the same function.

**`squad_set_member_permissions` sets the menu's three switches.** The input
is `level` (`ask_first`, `play_it_safe`, `act_on_its_own`), `manage_team` and
`connectors`. The bridge writes them the way the menu does: `permissionMode`,
then `withTeamManagement` and `withConnectors` across every folder override.
It is revision-checked like other profile edits, and the profile now returns
`access: { level, manage_team, connectors, launch_policy }`. Operator
clients get it too.

**A level saved anywhere sets the run policy.** The first version of this
change wrote only `permissionMode`, assuming runs derived their policy from
it. They do not: `launch.policy` is read when a desktop chat, member thread,
channel goal or routine starts (server.mjs `payload.policy ||
agent.launch?.policy`, server/routes/member-threads.route.mjs,
server/routes/channel-goals.route.mjs, src/App.jsx). `launch` is also not a
revisioned profile field, so the desktop never takes it from the bridge.
That first version would have left a member set to Play it safe over MCP
launching with `yes`. `withLaunchForLevel` (src/lib/member-shaping.js) now
sets `launch.policy` from the menu's mapping whenever `permissionMode`
changes. It runs in the bridge's `setAccess` save and in
`mergeMemberProfile`, which is how the desktop takes bridge edits. A level
change made anywhere therefore launches as that level on both sides.

**A member never grants more than it has without the person.** Levels rank
Play it safe < Ask me first < Act on its own. A request for a higher level
than the acting member's, or for Manage the team or connectors it does not
have, asks the person even when its own Manage the team is on, and the
question says what is beyond. Taking permissions away never asks.

**An unanswered question says so.** "Denied" and "did not answer in time"
are now separate refusals. The second one tells the member to ask in its
reply or to ask for Manage the team.

**Group chats hold 30 members.** One constant, `GROUP_CHAT_MAX_MEMBERS`,
sets the bridge limit, the MCP schema and the composer.

**A name the person types addresses that member.** `namedMemberIds`
(src/lib/channel-responders.js) finds members a message names in whole
words, in the order named. A full name always counts. A first name counts
only when no other member in the conversation shares it. Names under three
letters, @tokens, email addresses, links and inline code are ignored. With
no @mention, a named member is treated like a mention (`mode: "named"`,
rule `named`). It wins over Lead and Auto and never calls the pick model.
It applies only where the person typed the message: desktop root messages
and thread follow-ups (`byName: true` in `resolveChannelMentionTargets`),
the phone's `group.message`, and the pick route. Agent replies and channel
purposes keep @-only routing.

## Evidence

Run in the lane `lane/leader-mcp-routing`:

- `node scripts/check-leader-management.mjs` (new): a pre-0317 leader's
  `squad_create_group_chat` with the screenshot's input reaches
  `POST /api/group-chats` with no question; a grant of connectors the leader
  lacks asks, times out with the new wording, passes on Allow once and fails
  on Deny; a member without the switch still asks. Name cases: "what do you
  need Mara?" goes to Mara only; a shared first name goes to everyone; "Max
  Steel" picks one; addresses, links, code and "Maraschino" name nobody; an
  @mention beats a name; a name beats a lead.
- `node scripts/check-control-plane.mjs`: 292 checks pass (284 before). The
  new ones save all three switches through the real bridge over stdio MCP,
  check the launch policy follows the level (`yes`, then `restricted`),
  preserve other abilities, change only what was sent, and reject an
  unknown level.
- `check-member-management` expected "did not approve" for a Deny; it now
  reads "denied". Also passing unchanged: check-agent-channel-actions,
  check-channel-mentions, check-responders, check-group-chats,
  check-permission-approvals, check-permissions, check-team-proposals,
  check-run-channel-actions, check-channel-lifecycle, check-channel-replies,
  check-mobile, check-mobile-host, check-member-by-chat.
- `check-permission-policy`, `check-team` and `check-control-plane` had tool
  lists to update for the new tool. `check-team` asserted that a member with
  every Manage the team tool allowed still got a channel *proposal*; under
  this decision it gets the channel, and the assertion says so.

Not done: a live run in the installed app against a real engine. The
screenshot's failure was reproduced through the adapter with stand-in
bridge calls, not with Autohand Code calling the MCP server.

## Consequences

- A leader with Manage the team now creates channels and group chats, and
  changes routines, without asking. Before this change, someone could have
  wanted Manage the team on with channel creation still on ask. That only
  works now with an explicit `block`, or by turning the switch off. Today's
  menu has no per-tool ask for these under the switch.
- A plain name now routes. "Mara's plan is good, everyone check it" goes to
  Mara only, and a member named after a common word (Sage, Echo) gets
  messages that mention the word. Saying "everyone" does not override a
  name; @here does. That trade was taken because the owner's case, a
  question to one named member, is the common one.
- Name routing is not applied to agent replies, so a member saying "Mara
  will take it" still needs an @ to hand over. That is deliberate:
  otherwise every summary that names a teammate would start a run.
- The composer's "who answers" hint does not preview a name match. The
  thread label shows it after sending.
- The 15-second ask window is unchanged. The wording is fixed, but a person
  away from the screen still misses the question. Making these questions
  wait in the Inbox would need the management call to survive the engine's
  tool timeout, which this change does not attempt.
- `withLaunchForLevel` now runs on every merge and save. A hand-set
  `launch.policy` survives an edit that keeps the level and is replaced
  when the level changes. Before, the menu was the only thing that changed
  levels, so it did the same thing, but only when used.
