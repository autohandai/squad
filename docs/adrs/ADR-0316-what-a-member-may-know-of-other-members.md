# ADR-0316: What a member may know of other members

Date: 2026-12-02
Status: Accepted (owner decision); not landed
Supersedes: ADR-0115's "a member is told what other members were asked" and
"nothing is hidden between members of one squad"

Amended by ADR-0368: a memory saved in a channel or group is shared with its members by default. One-to-one chats stay private.

## Context and evidence

Recall (ADR-0115) told every member, at the start of a direct message, what
other members were recently asked and what they replied: the newest five turns
(120 characters asked, 160 replied) and five saved chats. ADR-0115 chose that.
It also left out channels a member is not in, but only in its channel section:
turns from private channels and private groups (ADR-0203) were quoted as other
members' turns. An in-process test with fixture runs failed 7 of 9 cases on
709da4e; no real conversation was read.

It came to light in `check-collaboration-cycle`: a diagnostic run printed the
Reviewer's prompt, where recall quoted "Tester opened this channel: …" from a
channel the Reviewer was not in. My first diagnosis, that recall was showing raw
SQUAD_ACTION lines, was wrong: replies are stored with those lines removed. The
channel-purpose turn's title was the quote.

Asked how far it should go, the owner said (2 December): "they can only see
group chats they're in, memories and dreams they share or when they initiate
conerstaion between them."

## Decision

A member's recall carries another member's material only from:

1. Channels and groups it is a member of now. A public channel it is not in is
   left out, as the channel section already did.
2. Memories and dreams shared with it. Those come from the memory library
   (`canReadMemory`) and Dreaming's sharing setting (ADR-0293), unchanged here.
3. Messages between members: the sender is told of the answer to its own
   message. A run now records who it answers (`teamMessage.fromId`), which run
   history keeps.

The owner's one-to-one chats with another member are never included, live or
saved. A turn whose origin is not recorded is known only to the member that
ran it. Absent and null mean the same: a direct message, or a run saved before
its channel was recorded, cannot be told apart, and both stay out.

A handoff carries what it carried before: by mention, the person's original
message and the earlier handoff go with what the member wrote. Sending it is
the owner's own act.

Later the same day the owner settled the rest:

- (Ended by ADR-0369, 2026-12-30: members no longer have recipe tools.)
  Recipes: a member is shown the recipes it saved, ones saved for it, and the
  person's recipes for any member; not another member's, and not the person's
  for another member. Recipes have no sharing of their own, so that is the
  whole rule. The person's Recipes page lists them all. A recipe now records
  `savedById`; one a member saved before that is shown only to the member it is
  for, since who saved it can't be proven.
- Project memories stay readable by any member working in that folder.
- The Chief of Staff follows the same rule, with no exception.
- Automations stay behind Ask.

The owner's chat with a member (`transcriptFromRuns`) no longer takes another
member's message for something the owner typed. `isPersonTurn` says yes to a
teammate's message, because it tests only for channels, goals and request id
prefixes; `isPersonRun` now says no to a run that answers one. The exchange
stays in the runs list and the member's History.

## Every other path, from reading

| Path | Result |
| --- | --- |
| Saved chats (`squad_read_chat`) | Own chats only (`chats.read(session.memberId, …)`). |
| Channel thread context, `squad_channels`, `squad_channel_messages`, groups | Membership checked on the bridge. |
| `squad_recall`, search, graph, read memory | `canReadMemory`: team, own, shared with it, or its project. Collected profile and CLI memories are scoped to their member. |
| `squad_work_plan`, `squad_replies`, automation nudges, outside messages | Own records only. |
| `squad_team` | Name, role, skills, folders, whether it is working. No conversation text. |
| Project observer | Project files, not conversations. |
| Opening briefing | The member's own audit records. |
| Chief of Staff's suggestions ("Try asking") | Built from every member's run titles, shown to the owner; sent only if the owner picks one. Unchanged. |
| `squad_list_recipes` | Ones the member saved, ones saved for it, and the person's for any member (owner decision below). |
| `squad_list_routines`, `squad_get_member_profile` | Any member's automations and instructions, behind the member's permission for the tool (Ask by default). Unchanged, by the owner's decision. |
| Handoff by mention | Adds the owner's original message (1,200 characters) and any earlier handoff to what the member wrote. Unchanged: `check-collaboration-cycle` requires it. |
| Search, activity, history and control-plane routes | Not member tools, but local bridge routes; not traced as something a member with a shell could call. |

Goals, skills, mail, voice and connectors were looked at for conversation text
only by searching, not read line by line.

## Consequences

- A member no longer knows what its teammates were asked unless it was there.
  "Ask Noah what we decided" needs `squad_message`, a channel, or a shared
  memory. The Chief of Staff loses the squad-wide view in recall and in
  recipes too, by the owner's choice.
- A member saving the same request and member as a recipe it can't see gets
  its own copy instead of changing that one, so the list can hold two alike.
- Old turns answering a member's message, saved before this, have no
  `teamMessage` and drop out of the sender's recall.
- The owner's words to one member still reach others by a handoff, by a memory
  that member saves for the team or project, and by a shared dream.
- `isPersonTurn` is unchanged, since tool approval and admission read it. A
  teammate's message is excluded where it mattered: it no longer stops work a
  member started between messages with "You sent a message", and neither sets
  off nor uses up the repeated-work nudge. Recipe spotting still counts it.
- A task a teammate assigns runs through the member's queue in its own session
  and still counts, and shows, as the person's turn. Hiding it would hide work
  done in that chat; it would need a label. Runs saved before this change
  carry no record of the sender and still show too.
- A member with a shell can read files on the computer; this governs what
  Squad puts in front of it, not the filesystem or the bridge's local routes,
  which are local-auth's subject.
- A reply line starting `SQUAD_ACTION:` stays automatic, with no approval
  prompt (owner, 2 December). Known risk: the bridge cannot tell a line the
  member meant from one it copied out of a channel, file or page; a copied
  line counts, with the replying member's authority.

## Verification

`scripts/check-recall-membership.mjs`, through the guard: six cases failed
before the change (db6dafb), 20 of 20 pass after, and the transcript, Stop and
nudge cases added with it (28). `scripts/check-recipe-visibility.mjs`, the real
team service and recipe store in process: five cases failed before (83a65cd),
10 of 10 after; the overwrite cases failed before (a54b6d3), 15 of 15 after; check-recipes passes. On a scratch copy of
lane/hermetic-checks with the same code: check-chats (a real bridge and a fake
Claude Code, asserting a second member's prompt no longer holds the first's
chat), check-transcript, check-reliability, check-goal-bridge and
check-team-wait-budget exit 0. Not run: any browser check, any real engine.
