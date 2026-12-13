# ADR-0312: A tool token opens only its own route

## Context

A request carrying a member's tool-token header may skip the context id. That
was allowed for every route under `/api/team/`, `/api/vault/` and
`/api/computer-use/`, whatever the header held, while only the tool endpoint
itself checks the token. A made-up value therefore stood in for the context id
on the person's own routes beside it. Seen on lane/local-auth, where the same
made-up header reached the vault; not run on this branch.

## Decision

Tool-token headers stand in for the context id only on `/api/team/mcp`,
`/api/vault/mcp` and `/api/computer-use/mcp`, whose handlers check them.

## Consequences

- The context id is public to any program on the computer, so this closes a
  wrong door, not the local API. A member's real token is still readable by
  other programs of the same user (ADR-0311).
- A new tool endpoint must be added by its exact path.
