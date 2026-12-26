// Which requests offer a connector, and what stands in the way (ADR-0360).
import assert from 'node:assert/strict';
import { FEATURED, GOOGLE_ENTRIES } from '../server/connectors/catalog.mjs';
import { CONNECTOR_APPS, connectorApp, connectorForRequest, connectorGap, continueRequest, declineOffer, offerDeclined } from '../src/lib/connector-intent.js';

const offers = {
  gmail: ['check my email', 'Check my emails please', 'any unread emails in my inbox?', 'Can you go through my inbox and tell me what matters?', 'draft a reply in Gmail to Ana', 'summarize my unread mail'],
  'google-calendar': ["what's on my calendar tomorrow", 'Do I have anything in my calendar on Friday?', 'move my meetings today to next week', 'add lunch to Google Calendar'],
  'google-drive': ['find the budget in Google Drive', 'read the Google Doc about pricing', 'search my drive for the contract'],
  github: ['list the open issues on GitHub', 'review my open pull requests', 'check our pull requests'],
  linear: ['show my Linear issues', 'create a ticket in Linear for this bug'],
  atlassian: ['update the Jira ticket', 'find the spec in Confluence'],
  notion: ['search Notion for the roadmap'], figma: ['look at the Figma file'], sentry: ["what's new in Sentry"], composio: ['post this to Slack', 'read my Outlook inbox'],
};
for (const [id, requests] of Object.entries(offers)) for (const text of requests) assert.equal(connectorForRequest(text)?.id, id, text);
const quiet = ['write a regex that validates an email address', 'add an email field to the signup form', 'build a calendar component', 'fix the failing test', 'use a linear gradient', 'send an email template to the repo', 'implement Stripe webhooks',
  'what is a linear function', 'the notion of time', 'refactor the inbox page', 'hello', '', 'run `check my email` in the shell', '```\ncheck my email\n```', 'open https://github.com/x/y', 'explain email', 'drive the point home'];
for (const text of quiet) assert.equal(connectorForRequest(text), null, text);

const catalogue = new Set([...FEATURED, ...GOOGLE_ENTRIES].map((entry) => entry.id));
for (const app of CONNECTOR_APPS) assert.ok(catalogue.has(app.id), `${app.id} can be installed`);
assert.equal(connectorApp('Google Calendar').id, 'google-calendar'); assert.equal(connectorApp('nonsense'), null);

const app = connectorApp('gmail'), ready = { enabled: true, health: { state: 'ready', tone: 'ok' } };
assert.equal(connectorGap({ connectors: [], app, allowed: true }), 'connect');
assert.equal(connectorGap({ connectors: [{ name: 'Gmail', google: { product: 'gmail' }, ...ready }], app, allowed: false }), 'allow');
assert.equal(connectorGap({ connectors: [{ name: 'Mail', catalogId: 'gmail', ...ready }], app, allowed: true }), '');
assert.equal(connectorGap({ connectors: [{ name: 'Gmail', ...ready, enabled: false }], app, allowed: true }), 'fix');
assert.equal(connectorGap({ connectors: [{ name: 'Composio', ...ready }], app, allowed: true }), '', 'Composio reaches it already');
assert.match(continueRequest(app, 'check my email'), /Go on with what I asked: check my email/);

const kept = new Map(), storage = { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value) };
declineOffer(storage, 'ana', 'gmail', 1000);
assert.ok(offerDeclined(storage, 'ana', 'gmail', 2000) && !offerDeclined(storage, 'ben', 'gmail', 2000) && !offerDeclined(storage, 'ana', 'gmail', 1000 + 8 * 86_400_000));
console.log(`PASS connector offers: ${Object.values(offers).flat().length} requests offer an app, ${quiet.length} stay quiet.`);
