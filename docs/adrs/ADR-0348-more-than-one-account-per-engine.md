# ADR-0348: More than one account per engine

Date: 2026-12-23. Status: Accepted. Builds on ADR-0122, ADR-0231 and ADR-0305.

## Context and evidence

A person can have a work and a personal subscription to Claude Code or Codex.
Squad used whichever one the CLI was signed in to, for every member. Codync,
compared in December 2026, lets each agent use its own login.

Observed with Claude Code 2.1.356 and codex-cli 0.179.0 on macOS:

- `CLAUDE_CONFIG_DIR` and `CODEX_HOME` each move everything about a sign-in to
  another folder. With an empty folder both CLIs say they are signed out.
- Codex fails if the folder does not exist, so Squad creates it first.
- Both CLIs prefer an API key or token in the environment over the folder's
  sign-in, so moving the folder is not enough on its own.

While doing this we found that **Sign in** for Claude Code and Codex in Runs
with had stopped working: the ownership broker keeps `/api/harnesses/login`
for the Autohand account and answered "Choose Autohand sign-in".

## Decision

**An account is a private folder and a name.** Folders are
`engine-accounts/<engine>/<id>` in the Squad's own state, readable only by
this user. Squad runs the vendor's own sign-in there and never reads the
credentials. The person's own `~/.claude` or `~/.codex` is the **Default
account**. Squad never renames, moves or removes it.

**A turn on an account gets only that account.** Squad sets the folder and
removes the API key and token variables that would outrank it. The default
account sees the environment it always saw.

**A missing or signed-out account stops the turn.** It never falls back to
the default sign-in, which may be somebody else's bill. Only the member's own
fallback list can move the work.

**The account is part of the engine choice**, saved as `harness.account` and
absent when it is the default, so existing members are unchanged. Saved
conversations, model lists, readiness and fallback cooldowns are kept per
account. The same engine on another account can be a fallback. Changing engine
goes back to the default account.

**Members can't choose accounts.** A member allowed to edit its fallbacks names
engines and models; rows it keeps stay on the account the person chose. MCP
client tokens can't reach the account routes.

**Sign-in for both engines moved to `/api/engine-accounts`**, including the
default account, which repairs the button. The Autohand flow is unchanged.

## What the check found

- A turn on a just-removed account ran on the default sign-in. Readiness is
  cached for five minutes and the cache was read before asking whether the
  account still existed. The first version of the check passed anyway, because
  it restarted the bridge just before removing the account. It now runs a turn
  first, and fails without the fix.
- Project reviews and dreaming start engines by a path of their own and
  ignored the account. They now use it. This was found by reading the callers,
  and the check does not cover it.

`check:engine-accounts` uses stand-in CLIs through the real bridge and broker.
Its stand-in for
Claude Code takes the argument path. The Agent SDK path, which current versions
use, was run once by hand with a fake executable: the account's process had no
key or token, and the default's had both.
Signing in to a real second subscription was not tried: it needs a person in a
browser.

## Consequences and limits

- An extra account starts with its own empty settings. MCP servers, plugins and
  instructions in `~/.claude` or `~/.codex` don't apply to it.
- Moving a member between accounts starts a new engine conversation on the
  other one. Squad's own chat history and memory stay.
- The usage limits display still shows only the default account.
- Accounts stay on this computer. Backups name every file they take and don't
  include them. A member restored elsewhere asks for another account.
- Only Claude Code and Codex. ACP agents have no common way to move a sign-in.
- Up to ten extra accounts per engine.

Correction, 2026-12-23: the browser check failed once in CI with "the default
account is not billed instead" (7 runs, not 6). No turn had used the default
account. Squad had started Claude there without a message, to read its usage and
models, and the check counted that as a turn. It now counts only calls with a
message (`-p`).
