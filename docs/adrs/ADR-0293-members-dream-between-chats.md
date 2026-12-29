# ADR-0293: Members dream between chats

Status: Accepted
Date: 2026-11-30

Amended by ADR-0368: dreams also read what the person posts to a channel or group, and can be undone.

## Context

The owner asked that members "dream": between chats, a member tidies its own
memory from what the person said, in a session of its own, with fixed checks
deciding what it may save. Their brief, from a reference panel they shared:
it runs after N quiet minutes (15 by default, configurable) or after every
turn, or once memory is nearly full; it adds memories (green) and takes out
ones that went out of date or moved into a note (red); what it adds quotes
something the person typed, never pasted text, the member's replies or other
members; it never rewrites what the person wrote except to put a passed date
into the past tense; before memory fills it moves detail word for word into
notes by topic, keeping one line per topic that points to the note; and a
tab only shows what it did. It had to go through the existing memory
workflows and MCP, not a parallel system.

What already existed, read before writing anything:

- **Two memory homes.** The member profile's `memory` list (up to 100 lines,
  saved through the revisioned profile, ADR-0048/0057) and the team store's
  entries (`team.json`, ADR-0134), where `squad_remember` with scope `me`
  saves a member's private memory. The team store holds 200 entries of up to
  500 characters across the whole squad and refuses a save when full
  ("Team memory is full (200 entries)"). Every squad_* memory tool
  (`squad_recall`, `squad_forget`, `squad_update_memory`,
  `squad_search_memory`, `squad_read_memory`) goes through the memory
  service (`server/memory/service.mjs`) with the member as the actor.
- **What the person typed.** The bridge's runs keep `person` and
  `personPrompt` for every direct message (ADR-0163), with the newest 200
  restored after a restart; `isPersonRun` already tells a person's message
  from a goal, automation, observer or channel turn. Nothing recorded which
  part of a message was pasted: the composer had no paste handler at all.
- **A separate, tool-free session on the member's engine.** The project
  observer (ADR-0071) already runs one: Autohand's answer-only Blueprint RPC
  with an attested tool-free profile, Claude with `--tools ''`,
  `--safe-mode`, `--strict-mcp-config` and no session persistence, Codex
  with `exec --sandbox read-only --ephemeral`. It took only the observer's
  own envelope.
- **An after-turn seam.** `executeChatTurnInner` sees the end of every turn
  on every engine (ADR-0287 records member files there).

## Decision

Dreaming tidies the member's **private memory in the team store** (scope
`member`), the memory its own MCP tools read and write, and nothing else.

- **Rules** (`src/lib/dreaming.js`, pure, shared by bridge and browser):
  the engine proposes `{ add, remove, pastTense, move, note }` and
  `validateDream` decides. An added line or note line must be a verbatim
  quote (whitespace aside, a trailing full stop allowed) of one typed
  message, at most 500 characters, and not look like a secret. It must say
  something (one word outside a fixed list of courtesies and little words),
  and one or two words must be a whole sentence of the person's, so a cut
  cannot drop a "not". A removal must quote the person saying the line is out of date. A
  past-tense change is allowed only for a line naming a full date before
  today, and only through a fixed list of word swaps (is→was, are→were,
  will be→was/were, has/have→had, …); every other word must be identical. A
  move carries the line's own text, never the model's. A pointer line
  ("Release: see the note “Release”.") is written by Squad, one per topic,
  and cannot be removed while its note exists. At most 30 changes a run, 30
  topics, 100 lines a note. Every refusal is kept with its reason.
- **Typed words only.** `PromptTextarea` reports pasted text; the chat sends
  it as `personPasted` beside `personPrompt`; the run and its history keep
  it; `typedText` takes it out before the dream reads the message. A
  dream reads a run's `typed` text and nothing else: the composer's own text
  (`personTyped`), kept by `beginChatRun` only for a turn marked as the
  owner's in the app (`owner-turn.mjs`), stored in run history, and read
  only from a person run with no channel. There is no fallback to `personPrompt` or `prompt`. A
  follow-up sent from the app while the member is busy keeps its words: the
  queue store stamps them from a marked payload (`stampWords`), never from
  body fields, and the dispatcher hands them on under a mark of their own
  that dreams read and shared lines do not accept. Editing a queued message
  drops the stamp; the API does not list it. The member's replies, other members,
  automations, queues, recipes and other members' chats have no `typed`.
  (Corrected 2 December; see Corrections.)
- **Applying** goes through the memory service as the member
  (`remember` with scope `me`, `update` with `expectedText`, `forget`), the
  calls the squad_* tools make, so authorship, duplicates, secrets and the
  store's limit are enforced in the same place.
- **Notes** live in the member's dream record and are collected into the
  memory library as private records (`sourceType: note`), through a `notes`
  source added beside `artifacts`, so `squad_search_memory` and
  `squad_read_memory` find them.
- **Session:** `createProjectObserverReview` now accepts an `envelope`, and
  a dream reuses the observer's isolated runtime: the member's engine first,
  then its saved fallbacks in order (ADR-0155), until one answers.
- **When** (`createDreamScheduler`): off, after every turn, or when idle
  for N minutes (default 15, 1–1440), checked once a minute against the
  time of the person's newest unread message. "Nearly full" is the team
  store at nine tenths of its limit and starts a dream at the end of a turn
  in either mode; off means off. A dream never starts while the member is
  working, and never twice at once for one member.
- **Retries:** failed runs in a row back off: the next try 1 hour after the
  first failure, 4 hours after the second, none after the third. Any of
  them ends when the person types something new or the member's engine or
  fallbacks change. The count, the engine it failed on and the reason are
  kept in the member's record, so a restart does not reset it, and the
  Dreaming page says "Last tidy failed: <reason>" with when it will try
  again. A turn that ends while the member still reads as busy is
  remembered and picked up by the next minute's check. See Corrections.
- **Checkpoint:** the newest message a run read. It moves only when the
  engine answered with a parsable proposal, even if every change was
  refused; an engine failure is a failed run and the same messages are read
  again next time. A run reads at most about 6,000 characters, oldest first;
  the rest wait for the next run.
- **Record:** `<stateDir>/memory/dreams/<memberId>.json` (0600) keeps the
  member's own setting (or null for the squad default), checkpoint, notes
  and newest 50 runs with what was added, removed, changed, noted and
  rejected. The squad-wide default is `dreaming` in the memory library
  settings. `GET /api/memory/dreams/:id`, `PATCH …/settings`, and a
  read-only `squad_dream_log` tool on the existing autohand-squad MCP server
  read it; no second MCP server.
- **Sharing** (asked for on 1 December: "they also share with each other
  their dreams"): a line a dream adds carries `dream: true` and stays in the
  dreamer's private scope. Which other members may read it is worked out on
  every read, in the memory service's one authorization boundary, from the
  dreamer's `share` choice or the squad default `shareDreams`, so turning it
  off withdraws at once, by id too. On by default. Readers see the line and
  "Shared from Eva's dreams" through the same memory tools; not titles, tags
  or groups put on it, and they cannot change it. It is not put in their
  prompt. Re-tensed, moved and removed lines follow the original; a line
  rewritten by the person or a tool is no longer a dream line. Notes follow
  the switch line by line: only lines a dream wrote or moved from a dream
  line are shared, in a separate record without the engine-worded topic; a
  private line moved into the same note is neither shown nor searchable. The
  record, pointer lines and refused list are never shared. Members that run
  on another computer are not readers. Dreams are never shown shared lines
  and may quote only what was typed to that member, so nothing echoes.
- **Only in the owner's turns.** Shared lines are read only in a turn the
  owner started by typing in the app on this computer
  (`server/memory/owner-turn.mjs`): a direct message, from a page on this
  computer's own address, with no bearer token or remote transport, and not a
  channel, teammate delivery, goal, automation, Telegram, draft or handoff.
  Everything else, and every start that is not known, reads none, by search
  or by id. The mark is a Symbol, so it cannot come from a request body or a
  saved queue. One credential serves a member's turns in sequence, so an
  owner turn opened over another start's unfinished turn reads none either.
- **Backups** carry each member's notes, checkpoint, setting and sharing
  choice in that member's own part, beside its private lines, plus
  the squad defaults in a whole-squad backup; dream lines and edit marks keep
  their flags. A member following a default of off restores as off when the
  default is not in the same backup. Damaged parts are dropped, and an
  unclear sharing choice restores as off. The run log is not backed up.
- **UI:** a Dreaming page in the member profile, after Memory: the five-line
  explainer in Squad's words, the one setting, and the record as divider
  rows with soft green and rose lines; refusals behind a text toggle. Settings
  › Memory holds the default.

Dreaming is on by default (idle, 15 minutes), as the brief described the
default; Settings › Memory or the member's page turns it off.

## Evidence

- `scripts/check-dreaming.mjs` (99 checks in 6f48be7, 147 after the corrections, 192 with sharing, 238 with the turn rule and
  backups, 257 with the origin of words, 288 with the follow-up queue, 328 with
  the phone; `check:dreaming`, written before
  the code and seen failing on the missing modules): the validator rules and
  every refusal reason; the scheduler on a fake clock (nothing at 14
  minutes, a run at 15, a 45-minute setting, every turn, nearly full, off,
  busy then free, no overlap); a real team store and memory service where a
  failed run leaves the checkpoint and a successful one applies exactly the
  passing changes, leaves team lines and another member's lines alone, and
  writes notes that `squad_search_memory` finds through the team service,
  and `squad_dream_log` returns the member's own record. Breaking the quote
  rule, or moving the checkpoint on failure, each made it fail.
- `scripts/check-dreaming-browser.mjs` (`check:dreaming:browser`): the page
  in a real browser against an isolated bridge, green and red lines, the
  refusal toggle, read-only rows, the member and squad settings.
  Screenshots in `.codex-artifacts/dreaming/`.
- A live run on 30 November through the real Claude CLI (requested as
  haiku, see Cost) against a scratch store:
  given "Heads up: exports go to the archive bucket now, we stopped using
  staging. Also please keep replies short and in plain English." with a
  pasted error line, it removed "Exports go to the staging bucket." quoting
  the person, added the two quoted lines, put "I am in Wellington on
  2 November 2026." into the past tense, and the pasted line never appeared.
- `check-project-observer`, `check-project-observer-bridge`, `check-team`
  (tool list pin updated), `check-control-plane`, `check-permission-policy`,
  `check-transcript`, `check-chats`, `check-chief-of-staff`,
  `check-instruction-blocks`, `check-jsx-imports`, the web build and
  `check-render` pass.

## Corrections

The first version, committed as 6f48be7, had two scheduling faults found
on rereading after the merge, not by any check:

- A failed run leaves the checkpoint where it was, so its messages stay
  waiting, and the idle check saw them as due again a minute later. An
  Autohand member on a hosted provider with no fallback (its dream always
  fails, ADR-0071) would have made one model attempt a minute, indefinitely,
  and filled its record with failures. "A quiet member costs nothing" was
  true only of quiet members whose dreams succeed.
- An after-every-turn dream started two seconds after the turn; if the
  member still read as busy then, the turn was dropped and nothing picked
  it up until the next turn.

Both got failing-first tests in `check-dreaming.mjs` (105 checks). The
first fix (c38b85f) retried a failed run hourly, held in memory: still 24
attempts a day for a member whose dreams always fail, and reset by every
restart. The owner's lead asked for 1 hour, then 4, then stop until a new
message or an engine change, and for the reason on the page. That is the
back-off above, kept in the record (121 checks).

- The first version refused any quote under three words, which dropped
  "I'm vegan." in the demo below while "ok thank you so much" would have
  passed. The rule above replaced it. It still misses: filler outside the
  English list ("gracias"), one-word orders that read as facts ("Deploy."),
  a true answer made only of filler ("Yes please." to a question), and a
  longer fragment that leaves out a "not" earlier in its sentence.
- A line the dream put in the past tense still read "You" in Memory. The
  entry now keeps `editedBy` and reads "You, edited by Eva's dream"; the
  person's own edit clears it.
- This record and two reports called the 30 November live run "one Haiku
  call" and a dream "a model call". Neither was measured. See Cost.

- **This record said other members' words never reach a dream. That was
  wrong**, and so were two reports. Dreams read every `isPersonRun` run and
  fell back to its `prompt`. `isPersonTurn` does not look at `teamMessage`,
  so a `squad_message` from another member (also one asked from a private
  channel's thread), a task a member assigned, a queue item, Telegram, and a
  prompt the app wrote (a recipe, an Ask button) all counted as the person
  typing. Such words could be saved as the person's, used to remove a line,
  and shared with a member who was in neither conversation. The check could
  not see it: its fixture was already marked `person: false`, the answer it
  should have tested for. Found on 2 December by tracing the owner's rule
  about what members may see, not by a check. Section 9 of
  `check-dreaming.mjs` now builds runs with the bridge's own functions;
  each wrong source was red on the old code. Lines an old dream saved this
  way cannot be told apart, but no released build had it. `isPersonTurn` is
  unchanged (lane/recall-membership owns it).
- The first backup reading found notes were left out of backups, so a line
  moved into a note would have been lost on restore, and that restore kept
  only some library settings: sharing switched off would have come back on
  by default. Both are fixed above, with failing-first tests.

## Cost

One dream measured on 1 December (demo instance, the app's own scheduler,
member on Claude Code 2.1.332 set to haiku, two short messages, three memory
lines), from the CLI's own result message: $0.022192. claude-haiku-5-5: 1,676
input, 147 output (127 of them thinking), $0.000241. claude-sonnet-5-5: 2
input, 3,848 cache write, 649 cache read, 649 output (455 thinking),
$0.021951. So 99% of the cost was Sonnet, on a member set to Haiku.

Cause, from the CLI's help and code, without another call: the project
observer's runner, which dreams reuse, passes `--permission-mode plan`, and
Claude Code moves a session whose model setting is `haiku` to Sonnet in plan
mode (`ype("haiku")` returns `"sonnet"`; its bundled text: a session set to
"'opusplan', 'opusplan[1m]' or 'haiku' runs a different model in plan
mode"). The init message still names Haiku. That Sonnet wrote the answer is
inferred: Haiku's 20 non-thinking output tokens cannot hold the JSON that
came back. What Haiku's own request was for is not known.

The owner decided on 1 December to drop plan mode for dreams only:
`createProjectObserverReview` takes `planMode` (on for the observer, off for
dreams, which pass `--permission-mode default`). Tools and MCP servers stay
empty. The observer still pays the swap.

Verified once on 1 December, Claude Code 2.1.332, member set to haiku, a
scratch store, the dream service called directly with no bridge running:
modelUsage lists claude-haiku-5-5 only, 1,620 input, 2,818 cache write, 649
cache read, 1,061 output (875 thinking), $0.00126259. Init: `tools: []`, no
MCP servers. The inputs were close to the first measurement's but not the
same (one message rather than two, two memory lines rather than three), so
the two costs show the size of the difference, not an exact ratio. It added
"I'm vegan.", which the first rule refused. One run; other models and
engines were not measured.

The same demo wrote both added lines as the person's words, removed one line
with their words as the reason, changed one past date, refused "I'm vegan."
under the old rule, and kept a pasted line out of the prompt. Its chat
replies were canned and its paste was a simulated paste event.

## Consequences

- The profile's own memory list ("What … knows", up to 100 lines) and team
  or project lines are not tidied. Dreaming tidies what the member's MCP
  tools own; touching the profile list would mean writing the revisioned
  profile from the bridge, which another lane is reshaping.
- Quotes are verbatim, so added memories read as the person wrote them,
  lower case and mid-sentence included ("please keep replies short and in
  plain English"). That is the price of "only your words".
- Past tense covers auxiliary verbs only. "I fly to Sydney on 3 December
  2026" cannot become "I flew …"; it stays until the person says otherwise
  or it is moved to a note.
- **The paired iPhone** (owner's decision, 2 December; contract 0.18,
  capability `dream-words`). The phone sends `typed: { pasted }` on a
  `message` it wrote in its own composer. The phone host keeps the words only after `server/mobile/service.mjs` has
  opened that paired device's packet: adapter `message` then queues the
  message with a direct call (`enqueueFollowUp`, the queue route's own
  enqueue), not over HTTP, so no request can stand in for it and nothing
  about it travels in a header, a body field, an environment, a log, a trace
  or the item's launch. A first design left an in-memory note for the HTTP
  request to claim; the lead pointed out an earlier request with the same
  receipt id could claim it, so the note went. The store keeps words only
  for a new item: a retried receipt returns the existing item unstamped, and
  an item another request queued under the phone's receipt id first stays
  without words (different text under that receipt is refused). If the direct
  enqueue fails for any reason (queues not ready, a second copy of the queue
  module, an error), the message still goes over HTTP, untyped and teaching
  nothing, and the bridge logs it once (`mobile.typed_words.fallback`), so
  this path never loses or refuses a phone message.
  The phone's words do not make its turn one that reads shared dream lines.
  This covers the desktop side; Squad for iPhone sends `typed` in a later
  phone lane, and until then phone messages teach nothing.
- **Known gap:** messages from Telegram, Send now, a held folder question, a retry, a queued message that
  was edited and runs saved before this change do not, because nothing they
  carry proves the owner typed them. The owner uses the phone a lot, so this
  is a real loss.
- Text the app puts in the composer for the person (a suggestion, a template)
  and they then send counts as typed.
- **Found 2 December, wider than Dreaming:** the bridge trusts any request
  from this computer, and a member's shell runs on this computer (members
  have full access by default, ADR-0114). Such a member can send the app's
  Origin header with `personTyped` to `/api/chat` or `/api/queues` and be
  taken for the owner typing in the app: its words can teach its own or
  another member's dream, and the turn can read shared dream lines. It can
  also read every memory through the person's own API, or Squad's files on
  disk, with no help from Dreaming. So the owner-turn rule and sharing hold
  for members without shell or file access, not against one with them. The
  phone path cannot be forged this way. Not fixed here: it needs a proof the
  page has and a member's process does not, such as a per-launch token the
  desktop shell gives only its own window.
- "Nearly full" is the team store's squad-wide limit, not a per-member
  budget: one busy member can start dreams for itself, but only its own
  lines can be moved out.
- Autohand members on a hosted provider get the observer's
  `inference_destination_blocked` refusal from Blueprint (ADR-0071), so
  their dreams fail unless a fallback engine answers; the failure is in the
  record and nothing is lost.
- Each dream is one engine session, not one model call: see Cost. Idle
  dreams wait for new typed messages, so a quiet member starts none; a
  member whose dreams keep failing starts at most three for the same
  messages and engines, then waits for the person.
- A member stopped after three failures stays stopped while nothing
  changes, even if the provider recovers on its own; the page says to send
  a message or change the engine.
- The integration for 0.1.27 rebuilt `dist/`. The Dreaming browser checks use that bundle through the local bridge.
- Sharing on by default means something the person told one member, in
  confidence, can be looked up by every other local member, on engines and
  providers the person did not pick for that conversation. The page says so
  beside the switch; nobody is asked first.
- Sharing adds no path off this computer: cloud sync sends `team` lines,
  backups and `squad_export_member` take a member's own lines, marketplace
  and team files read MEMORY.md, and none of these see another member's
  lines. Squad cannot stop a member repeating what it read: in a chat,
  a channel that syncs, Telegram, or by saving it as team memory, which
  cloud sync does send. The owner's "never leaves" holds for Squad's own
  copying, not for what members say. The turn rule above keeps someone else
  from asking for a shared line; it does not undo what a member already read
  in an owner's turn and kept in its conversation, its engine's session or
  its own memory.
- The turn rule is strict, so it also refuses the owner in these: a message
  from the paired iPhone, one that waited in the queue because the member
  was busy, a channel message, the owner's own scheduled automations, and
  the Squad MCP connection. The bridge can't yet tell those from somebody
  else's. A program running as the owner on this computer could pretend to
  be the app.
- `squad_share_memory` is separate: a line shared that way stays shared.
- A backup from before this change has no notes to restore.

During 0.1.27 CI the 30-member idle fixture measured 2.1% bridge CPU against a 2% limit. The Dreaming timer was reading settings and checkpoints for members even when the run history held no typed messages. It now selects candidates from that same history before reading the roster. The library also skips reader discovery when there are no dream records to share. The timer period, backlog after restart and idle budget stay the same.
