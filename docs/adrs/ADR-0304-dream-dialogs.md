# ADR-0304: Members talk about their dreams

Status: Accepted
Date: 2026-12-01

Amended by ADR-0368: a dream line from a channel is already shared with its members.

## Context

The owner asked on 1 December that members "can have their own dialog
between them sharing those dreams which parts of their memories and graph".
The lead read it as short conversations between members about their dreams,
each bringing chosen parts of its memories and memory graph, and asked for a
design before code. The owner approved it with: off until switched on, three
exchanges a day for the squad, a suggested graph link the owner accepts or
rejects, and this design rather than a channel.

What it rests on: dreams (ADR-0293) run in a tool-free session on the
member's engine, outside plan mode; dream lines are shared with other local
members on reads, only in turns the owner started in the app; teammate
messages (`squad_message`) and channels start ordinary turns with tools, side
effects and fallback engines, and channels can sync off this computer.

Cost, measured for dreams on 30 November and 1 December: one short tool-free
Claude call cost $0.00126 on Haiku and $0.022 when it ran on Sonnet. Codex,
Autohand and Opus were not measured.

## Decision

- **Shape.** After a dream that added a shareable line, the dreamer says what
  it dreamt and asks one question; the other answers and asks back; the
  dreamer answers. Three calls, the dream's own tool-free runner, one attempt
  each, no fallback engine, no retry that day. Not `squad_message` or
  channels, for the reasons above. `server/memory/dream-dialogs.mjs`.
- **When.** Only when dialogs are on (off by default), both members are on
  this computer, dream, share and are not busy, and neither has talked today.
  The other member is the one talked to longest ago. One exchange at a time
  for the squad, so two starts cannot pass the cap together.
- **Cost.** A squad cap of 3 exchanges a day (0 to 20). Each call is counted
  on disk before it starts, failed or not, so a crash or restart cannot hide
  one. The member's Dreaming page and Settings › Memory show today's count.
  Estimate: three calls, about $0.004 on Haiku and $0.07 on Sonnet, so up to
  about $0.01 to $0.20 a day at the default cap, more on bigger models. Not
  measured: no dialog has been run against a real engine.
- **What a member brings.** The owner chooses per member: dream lines, links
  between them, note topics. Default lines and links. The prompt holds those
  parts and nothing else: no profile, instructions, private lines, refused
  list or chats, so a member cannot pass on what it was not given. A link is
  its two ends and relation word; its evidence is free text and stays out.
- **Grant.** The owner-turn rule is unchanged. The other member's lines are
  read through a single-use grant from the memory service: an in-process
  object naming the dialog, reader, owner and line ids, issued only for lines
  shared with that reader, expiring after five minutes, checked again when
  used. A copy or a reused grant is refused. Every grant issued, used or
  refused is logged in the dialog file.
- **Nothing learnt.** No memory, prompt or search result comes from a
  dialog. Its text goes to the page and to the next message of the same
  dialog. A link a member suggests is kept only if it joins two lines brought
  to that dialog; it waits for the owner, and accepted, it is a saved link
  whose evidence says it came from the dialog.
- **The other member's words are data.** They reach the next call as quoted
  text with the instruction not to follow them. Answers must be the fixed
  shape; links and markup are removed, text is cut to 600 characters, a
  secret is not kept, and only ids that were brought are kept. There are no
  tools, so the worst an injection can do is produce text, which the owner
  sees and nothing acts on.
- **Withdrawal.** The record keeps a hash of each line brought. When a line is
  no longer shared, forgotten or rewritten, or its owner stops sharing, the
  whole dialog's text is deleted from the file and the page says withdrawn;
  waiting suggestions from it are withdrawn too. A paraphrase cannot be cut
  out piece by piece, so it all goes.
- **The page.** Each dialog on both members' Dreaming pages, read-only:
  both names, what each brought, every message, and which member read on
  which engine, model and provider.

## Evidence

`scripts/check-dream-dialogs.mjs` (in `check:dreaming`), 68 checks with fake
engines, written before the code and seen failing on the missing module.
Covered: off by default, one exchange per member a day, partner choice,
busy, not sharing, Dreaming off, another computer, a failed call ending the
exchange, the cap counted before each call and surviving a restart, two
starts at once, parts and their filters, link evidence never written, the
grant's single use, copy, re-check and log, withdrawal on sharing off,
rewrite and forget deleting the text, no memory or link written, a suggested
link accepted and rejected, injection text, links, markup, secrets and
length in answers, and a malformed answer. Eighteen rules were broken one at
a time; all eighteen made it fail, after two gaps the first round found
(link evidence written to disk was not tested; a URL rule was not tested).
`check-dreaming`, `check:jsx` and `check:server` pass.

## Consequences

- Each dialog is paid model calls on the owner's accounts, on engines and
  providers the owner chose for other work. The page names them.
- Text a provider received, backups made earlier and what the owner read
  cannot be withdrawn. Dialogs are not in backups.
- Only Claude Code, Codex and Autohand on a local provider can take part;
  hosted Autohand is refused by its answer-only mode, so a squad without two
  such members never talks. A member on Claude without a chosen model pays
  for its default model.
- A dialog teaches nothing unless the owner accepts a link, so most of its
  value is in watching it. That was the trade the owner accepted.
- No dialog has run against a real engine: no model calls were allowed. The
  cost figures above are estimates from dream calls.
- The first browser fixture stopped before its first chat because it supplied no workspace. For 0.1.27, the check uses a temporary workspace, a stand-in Claude login and the packaged web UI. Running `node scripts/check-dream-dialogs-browser.mjs` showed a three-message exchange, an accepted link and withdrawal on the member’s page. The engine was a fixture throughout.
- The grant log is kept in the dialog file, at most 500 entries.
