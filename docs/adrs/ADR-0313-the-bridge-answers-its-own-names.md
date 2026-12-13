# ADR-0313: The bridge answers only its own names

## Context

A web page can point its own name at 127.0.0.1 (DNS rebinding). Its requests
then reach the bridge as same-origin, with the page's name in `Host`. The
broker never looked at `Host`: on a fixture bridge, the same attempt got the
API's answer (200) before this rule and 403 after (measured on
lane/local-auth, where the rule was first written, not on this branch).

## Decision

Without a served bearer on a served route, `Host` must be `127.0.0.1`,
`localhost` or `[::1]` with the bridge's own port, for the page as for the
API. A bearer excuses another name only on the routes whose worker handler
checks it; a page can send any header it likes to its own name.

## Consequences

- A tunnel or proxy that keeps another `Host` or port (`ssh -L` to a different
  port, `tailscale serve`, a reverse proxy) is refused, and used to work. That
  is the point, since each made any caller look local, but someone may have
  relied on it. The server image (ADR-0308) has to bring its own rule.
- This stops web pages. A program on the computer sends any `Host` it likes.
- The list of served routes is now written in one more place than the worker's
  handlers; a new served route must be added to `served-paths.mjs`.
