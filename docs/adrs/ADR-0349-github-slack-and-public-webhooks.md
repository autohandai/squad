# ADR-0349: GitHub and Slack triggers, and public webhook URLs

Date: 2026-12-23. Status: Accepted. Extends ADR-0254 and follows the
store-and-collect pattern of ADR-0262.

## Context and evidence

A webhook automation's URL is on the person's own computer. GitHub and Slack
cannot reach it unless the person runs a tunnel, and what they send is a large
document that says nothing about whether it is genuine or wanted. Codync and
Grok Bot, compared in December 2026, both start agents from these services.

## Decision

**One trigger, three sources.** A webhook automation says where its calls come
from: anything that sends JSON (as before), GitHub or Slack. The trigger is
still `webhook`, so schedules, history, backups, the phone and the MCP tools
need nothing new, and an existing automation behaves exactly as it did.

**Signatures are checked on the person's computer.** GitHub and Slack calls
need a valid signature over the exact bytes received, on the local URL as well
as the public one. The signing secret is never sent to Squad's server, shown
in a routine or written to a backup. Squad creates GitHub's secret for the
person to copy; Slack creates its own, and nothing from Slack is accepted
until it is saved. Slack's five-minute limit is measured from when the call
reached Squad, not from when this computer woke.

**The member gets a short description, not the document.** Each event is
reduced to a few fields and stays fenced as outside data. Events the person
did not choose, repeats of a delivery, edits, and messages or comments written
by apps start nothing.

**A public URL is an inbox, not a tunnel.** Turning on *Reachable from the
internet* registers `/v1/hooks/<id>/<secret>` on Squad API with the SHA-256 of
the secret. The server keeps each call until the computer collects it, then
deletes it. The computer asks every 20 seconds, only while an automation has a
public URL, and only for its own addresses, so two computers on one account do
not take each other's events. No connection into the computer is opened.

**Waiting and refusing.** An event that arrives during a run, or over the ten
a minute limit, waits on the server. A paused automation drops it, as its
local URL refuses it; otherwise resuming would start a week of old events.

**Limits.** 256 KB a call, 50 waiting per address, 5 MB waiting and 20
addresses per account, 1,000 calls a day per address. Calls are kept 7 days.
An address no computer asked about for 30 days is removed; a computer that
returns registers the same one again.

## What was learnt

- A new webhook had no source until Squad next restarted, so a plain one was
  read as a signed one. The existing records are filled in when loaded; new
  ones were not. Both now go through the same function.
- Turning an address off during a collection was missed until the next round.
  The new check failed on it; a change during a round now causes another.
- The first migration referred to a `users` table that this API does not have.

## Consequences

- **The server can read what is sent.** Calls are stored as received until
  collected. The person is told this beside the URL.
- An event can take 20 seconds to start a run.
- This only starts work. A member answers in Slack or GitHub through a
  connector it already has, not through this webhook.
- GitHub's *Redeliver* repeats the same delivery id, so it does not start a
  second run while Squad remembers it (the last 50).
- With *Comment added*, a member that comments with the person's own GitHub
  account can start itself. Comments by apps are skipped; for the rest,
  *Only when it contains* is the safeguard. The event is off by default.
- If the computer is offline when a public URL is turned off, it stops
  starting runs at once but the server goes on accepting calls until the
  computer reconnects, or for 30 days if Squad was closed first.
- If Squad stops between replacing a secret on the server and saving it here,
  the URL shown is dead until *New URL* is pressed again.
- The MCP tools can rotate and turn off a URL, but not choose a source or make
  one public. That stays with the person.
- Not tried with real GitHub or Slack deliveries. GitHub's published signature
  example is one of the checks; Slack's follows its documentation.
- Public URLs need the new Squad API. Against an older one the switch says
  they are not available yet, and everything else works.

Checks: `check:webhook-sources`, `check:routine-webhooks`,
`check:automations:browser` and `services/squad-api/test/hooks.test.ts`.

## Rollout

Deployed on 2026-12-23 from `08c9d5de`, version `d1da0dfb`, with migration
`0010_hooks.sql`. The version before it was `c5a6fa75`. Afterwards `/health`,
the marketplace and the release feed answered 200, an unknown webhook address
404 `hook_not_found`, and collecting without signing in 401. No signed-in
round trip was made on the live service.

- The code since the last deploy also held the relay mailbox (ADR-0300), which
  has not been approved for release. It was deployed with `SQUAD_MAILBOX=off`,
  and its address answered 404.
- The build hung after finishing its files. The cause was `docker image ls`
  waiting on a Docker that did not answer; `DOCKER_HOST` set to a missing socket
  for that one command let it finish in 2 seconds.
