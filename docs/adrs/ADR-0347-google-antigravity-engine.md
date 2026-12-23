# ADR-0347: Google Antigravity runs members through its own ACP server

Date: 2026-12-23. Status: Accepted. Builds on ADR-0122.

## Context and evidence

The owner asked for `agy`, Google's Antigravity CLI, as a supported engine.
It was already in the ACP registry (`antigravity-acp`), but Squad called it
"not installed" on a Mac that has it: the registry names the program
`antigravity`, and Google's installer puts `agy` on the PATH.

`agy` offers two ways in: print mode (`agy -p --output-format stream-json`)
and `agy acp`, an Agent Client Protocol server. Observed with 1.6.2 on macOS:

- `initialize` reports images, HTTP MCP servers and `session/load`.
  `session/new` took about 4 s and listed 48 models and a Plan mode.
- An edit asked for permission and offered only "allow once". The person's
  `agy` settings files were unchanged afterwards.
- The command `wc -l` ran without asking.
- Signed out, `session/new` answers in under a second with the protocol's
  sign-in error.

Google's FAQ (antigravity.google/docs/faq, read 2026-12-23) permits
"wrapping it with a third-party UI (for example, via Agent Client Protocol)"
and forbids using its OAuth tokens inside other software.

## Decision

**ACP, not print mode.** The existing adapter already does streaming,
permissions, resume, models and MCP over ACP. Print mode would need a fourth
parser and has no way to ask Squad for permission.

**Squad starts `agy acp --process-per-session` itself**, whatever the
registry copy says (`KNOWN_CLIS`). The first version only taught Squad the
name `agy` and took the arguments from the registry. It passed its checks and
hung on the owner's Mac: the registry copy cached there was from November and
described a separate server program with no arguments, so Squad started the
terminal app, which never answers. A fixture made from today's registry could
not have shown that. The published version is not shown either, since it isn't
the installed one.

**The id stays `acp:antigravity-acp`.** Squads already released know it.
`agy` and `antigravity` are accepted as names for it.

**Sign-in stays with Google's CLI.** Squad reads no token. A signed-out turn
fails with the command to run, `agy acp --login`.

A chosen executable path now keeps the registry's arguments for every agent
that ships as a binary, such as Cursor and OpenCode. They were dropped, which
would have started those agents' terminal apps in the same way.

## What was run

- Live, through Squad's adapter with the owner's `agy`: 48 models listed; an
  edit with Edit in folders; a second turn that resumed the session and
  recalled a word from the first; Plan only, which wrote nothing; and a
  signed-out home folder, which gave the sign-in message.
- `check:acp` covers the launch on macOS, Linux and Windows, the older
  registry entry, install commands and names. Checks can't reach a real `agy`
  (ADR-0302).

## Consequences and limits

- `agy` applies its own saved rules first. A command it already allows runs
  without asking Squad, also for a member with narrower access. Plan only
  also sets `agy`'s Plan mode, whose plan file goes in `~/.gemini`.
- Work uses the person's Antigravity quota. Squad doesn't show how much is
  left.
- Squad can't tell beforehand that `agy` is signed out, as with other ACP
  agents, so it says Ready until the first turn.
- New members get one automatic fallback per company. With both installed,
  Google's may now be Antigravity rather than Gemini CLI. Saved members don't
  change.
- `agy acp` appears in Google's changelog at 1.5.0. An older `agy` is not
  detected as too old.
- Windows and Linux launches were checked with fixtures only.
