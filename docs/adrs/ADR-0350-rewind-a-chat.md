# ADR-0350: Rewind takes a chat back to before one of your messages

Status: accepted, 2026-12-23

## Context

When a chat went the wrong way, the person could edit and resend only after a
*failed* reply. After a wrong but successful one, the choices were to argue
with it or start a new chat and lose the useful part. Grok Bot can take a chat
back to an earlier message and restore the bot's folder; Squad could not.

Hiding messages is not a rewind. The engine keeps its own session (a warm
Autohand Code session, or a Claude Code, Codex or ACP resume id), and the
bridge repeats what was said in other ways: recall, Dreaming, the runs.

## Decision

**The chat.** Every message of the person's has **Rewind** beside its time. The
messages before it stay. The whole chat goes to History first, with its engine
session. The live session is forgotten, and the next message starts a fresh one
that is told only what stayed. The person's words go back in the box, above
anything already typed there. A line above the box offers **Undo** until the
next message is sent.

**Every way back in is closed.** The kept chat is marked `rewound` and left out
of recall. The rewound turns' runs are marked too, so Dreaming and recipe
suggestions skip them. Undo, or opening the chat from History, clears the marks.

**A fresh Claude Code, Codex or ACP session is told the conversation**, as
Autohand Code's has been since ADR-0161. Before this, only a warm-session engine
got that replay, so a rewound Claude Code member would have forgotten
everything. It also helps merged chats, a changed engine or account, and a
session the engine lost. A resumed session gets no replay, nor does an engine
command (`/…`).

**Files are optional and narrow.** The folder is saved before a person's
message and again after the reply (`server/chats/turn-files.mjs`). A rewind
offers to put back the files that differ, names them, and is off by default. A
file goes back only if it is exactly as those turns left it. Anything changed
since, or by someone else between two of the turns, stays and is named.

- Folders inside a git repository are not recorded: git and Zit keep their
  history, and reply threads work in copies (ADR-0346).
- Folders over 1,000 files or 10 MB are not recorded either.
- Secrets (`.env*`) and dependency folders are neither saved nor changed.
- The copies live in a private repository in Squad's data. Nothing is written
  into the person's folder, and their git settings and filters are not used.

**The bridge keeps when the conversation began** (`markConversationStarted`).

## What was learnt

- **The first design for files would never have been used.** It covered only
  folders Squad makes for a member (`member-homes/data/workers`). Nothing makes
  those now except restoring a backup, and this Mac has none. Members work in
  `~/Documents/autohand-desktop` or a project, beside the person and each other,
  which is why the rule is per file and not per folder.
- **New chat had been undoing itself.** The browser check reloaded the window
  after a rewind and the rewound turns came back. New chat did the same on the
  code before this change. A window rebuilds its members from the bridge's copy
  when it loads, and that copy never had `conversationStartedAt` (0 of 27 members
  on this Mac), so every old turn still in the runs was merged back in. The time
  is now recorded on the bridge by New chat, Rewind and opening a saved chat,
  and an older window cannot move it back.
- **It then failed again, only on a busy machine.** A window saves its chats
  750 ms after the last change, and a reload that beats the save adds the
  window's messages to the bridge's without removing any, on purpose, so nothing
  is lost (ADR-0310). Removed turns therefore returned. That rule stays; a chat
  that is cleared, rewound or reopened is now saved at once.
- **Letting git write into the folder destroyed files.** An independent review
  before release reproduced it: a reply deletes `report.txt` and ignores it, the
  person makes a new one, and `read-tree -u` overwrote it for good. It was the
  same for a folder standing where a file had been (its `.env` went with it) and
  for `README.md` over `Readme.md` on a Mac. git's picture leaves those out. Now
  git only stores and compares. Squad asks the disk whether a place is free,
  creates files only where nothing is, and replaces or removes only bytes it
  recognises. Whatever stands in the way stays and is named in the dialog.
- **The composer's text runs ahead of the app's copy of it**, by a React
  transition. Taking the draft from the app's copy dropped words typed a moment
  before; Rewind reads the box itself.

## What was run

- `check-turn-files`: real git and folders. Exact bytes despite a
  `.gitattributes`, executable bits, odd names, edits by others, undo, links,
  git and large folders, a turn that could not be read, tidying after the limit.
  Six ways something of the person's can stand in a deleted file's place, before
  and after Undo. With 950 files the first message waited about 530 ms, later ones about 25 ms.
- `check-rewind`: a real bridge and a stand-in Claude Code with sessions. After
  the rewind nothing sent to the engine contained the rewound words; Undo
  resumed the original session id.
- `check-rewind-browser`: the whole flow in light and dark, with a reload, and
  New chat with a reload.

No real engine or subscription was used.

## Consequences

- What a member did outside the folder is not undone: messages, posts, emails,
  commits, saved memories, new members. The dialog says so.
- A file someone else changed *while* a rewound reply was running counts as that
  reply's. The dialog lists every file before anything happens.
- Files a `.gitignore` in the folder leaves out are not recorded, so a change to
  one is neither put back nor listed.
- When the old chat and what was posted since no longer fit in one chat, Undo
  brings the old one back and puts the newer one in History.
- Something an automation posted just before a rewind can reach the fresh session
  twice, once as news and once in the replay.
- Changes made by automations and goals are not recorded, so they stay.
- Only the turn's working folder is covered, not a member's extra folders.
- A turn whose files could not be read afterwards makes file rewind unavailable
  for it and earlier messages, instead of partly right.
- Undo for files ends with the line above the box. Opening the kept chat from
  History later brings back the chat only.
- The fresh session gets the last twelve messages that stayed, up to 12,000
  characters (ADR-0161), not the engine's full memory of them.
- A chat over 400 messages is refused, not trimmed, because it could not be kept
  whole.
- The phone and Quick Chat show the result of a rewind but do not offer one. A
  first message sent from the phone right after it carries no replay, the gap
  already named in ADR-0268.
- A window closed in the instant between a rewind and that save can still show the
  dropped turns again when it opens. The engine has forgotten them all the same.
- Each member keeps up to 40 turns of file copies on disk.

Correction, 2026-12-23: `check-turn-files` failed in Linux CI. It gave git 1 ms
to make saving fail, and git was sometimes done in time. A blocked lock file now
makes it fail every time. The other cases no longer use the real time limits,
because on a busy Mac the 1.5-second limit was passed and Squad gave up, as it
should. Rewind itself did not change.
