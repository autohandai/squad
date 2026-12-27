# ADR-0360: A chat offers the app a request needs

Date: 2026-12-27. Status: accepted.

## Context

"Check my email" to a member without Gmail got "I have no tool for that".
Connecting meant knowing that Settings › Connectors exists, adding Gmail,
finding the member's own connector switch (off unless allowed, ADR-0107), and
asking again. Other assistants offer the app in the chat and continue after.

## Decision

- **Two ways to an offer.** Words in the person's request
  (`src/lib/connector-intent.js`), with no model, so it shows at once on every
  engine. And a fenced `connect` block a member writes when it notices itself.
  Both draw the same line under the conversation: one missing step, Not now.
- **The message is never held back.** The member may have another way.
- **One yes covers the steps.** Connect also lets this member use connectors;
  the line says so before the click. When the app works, Squad sends the
  request back to the member once.
- **A block, not a tool.** Every engine can write one, it is saved with the
  reply, and it asks for nothing by itself: only the person's click connects.
- **Rather miss than interrupt.** The app must be named beside something to do
  with it, or the request must be about "my" mail, calendar or drive. Requests
  about building ("an email field") are left alone. Not now lasts a week for
  that member and app.

The install dialog is the one from Settings, so there is one sign-in flow.

## Evidence

`check-connector-offers.mjs`: 25 requests offer the right app, 17 don't.
`check-connector-offers-browser.mjs` connects a fixture Notion from the chat
and reads what the engine received: the request came back exactly once.

## Consequences

- The words are English only. In other languages the member's own block covers it.
- Allowing connectors is per member, not per app, so saying yes to Gmail also
  opens the other connected apps. The line says "your connectors".
- Gmail, Calendar and Drive still need the person's own Google client, or
  Composio, exactly as in Settings. This doesn't shorten that step.
- The iPhone app showed a `connect` block as text until ADR-0367, which sends it as a card.
- Squad can't see apps an engine is signed in to on its own, so it may offer
  one the engine already reaches. Not now ends that.
