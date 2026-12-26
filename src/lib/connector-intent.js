// Which app a request needs (ADR-0360): "check my email" needs Gmail. Words
// only, no model, so the offer appears the moment the message is sent and
// works on every engine. It would rather miss a request than interrupt one:
// an app is offered when it's named beside something to do with it, or when
// the request is about the person's own mail, calendar or files.
//
// Pure: scripts/check-connector-offers.mjs imports it from Node.

const DO = String.raw`(?:check|read|open|search|find|look (?:at|in|through|for|up)|go through|go over|summari[sz]e|triage|sort|clean(?: up)?|reply|respond|answer|draft|write|send|forward|show|list|get|fetch|pull|see|review|update|create|add|move|assign|close|post|share|schedule|book|cancel|sync|any|what(?:'|’)?s|what is|what are|do i have|how many|catch me up|tell me)`;
const MINE = String.raw`(?:my|our|the team(?:'|’)?s)`;
const near = (thing) => new RegExp(String.raw`\b${DO}\b[^.?!\n]{0,60}\b(?:${thing})\b`, 'i');
const mine = (thing) => new RegExp(String.raw`\b${MINE}\s+(?:\w+\s+){0,2}(?:${thing})\b`, 'i');

// `id` is the connector's catalogue id (server/connectors/catalog.mjs).
export const CONNECTOR_APPS = [
  { id: 'gmail', name: 'Gmail', what: 'read and draft your email', named: 'gmail|google mail', own: 'e-?mails?|inbox|unread (?:mail|messages)' },
  { id: 'google-calendar', name: 'Google Calendar', what: 'see your calendar', named: 'google calendar|gcal', own: 'calendar|meetings?(?: today| tomorrow| this week)?|availability' },
  { id: 'google-drive', name: 'Google Drive', what: 'find and read your files', named: 'google (?:drive|docs?|sheets?|slides?)|gdrive', own: 'drive' },
  { id: 'github', name: 'GitHub', what: 'work with issues and pull requests', named: 'github', own: 'pull requests?|github (?:issues?|notifications?)' },
  { id: 'linear', name: 'Linear', what: 'work with your issues', named: 'linear (?:issues?|tickets?|projects?|board|cycles?)|(?:in|on|from|to) linear', own: '' },
  { id: 'atlassian', name: 'Atlassian', what: 'work with Jira and Confluence', named: 'jira|confluence', own: '' },
  { id: 'notion', name: 'Notion', what: 'search and edit your pages', named: 'notion', own: '' },
  { id: 'figma', name: 'Figma', what: 'read your designs', named: 'figma', own: '' },
  { id: 'stripe', name: 'Stripe', what: 'see customers and payments', named: 'stripe (?:payments?|customers?|invoices?|subscriptions?|refunds?|dashboard|account|balance)|(?:in|on|from) stripe', own: '' },
  { id: 'sentry', name: 'Sentry', what: 'look into your errors', named: 'sentry', own: '' },
  { id: 'vercel', name: 'Vercel', what: 'see your deployments', named: 'vercel (?:deploy\\w*|projects?|logs?)|(?:in|on|from) vercel', own: '' },
  { id: 'supabase', name: 'Supabase', what: 'work with your database', named: 'supabase (?:projects?|tables?|database|logs?)|(?:in|on|from) supabase', own: '' },
  { id: 'posthog', name: 'PostHog', what: 'explore your product analytics', named: 'posthog', own: '' },
  { id: 'composio', name: 'Composio', what: 'use this app through Composio', named: 'slack|outlook|hubspot|salesforce|airtable|trello|asana|google contacts', own: '' },
];

// Building something about mail isn't reading mail; neither is code that calls the app.
const BUILDING = /\b(?:regex|validat\w*|component|template|endpoint|webhook|schema|migration|unit tests?|function|class|css|html|form|field|button|page|sdk|library|npm|integration|icon|logo|landing|signup|sign-up|cron|dns|smtp|oauth|implement|refactor|build an?|code (?:for|that))\b/i;

const compiled = CONNECTOR_APPS.map((app) => ({ app, named: near(app.named), own: app.own ? mine(app.own) : null }));

/** Apps whose name starts with what was typed after "@". */
export function appsNamed(query) {
  const wanted = String(query || '').toLowerCase();
  return wanted.length < 2 ? [] : CONNECTOR_APPS.filter((app) => app.id !== 'composio' && (app.id.startsWith(wanted) || app.name.toLowerCase().startsWith(wanted) || app.id.split('-').some((part) => part.startsWith(wanted)))).slice(0, 3);
}

/** The app a request needs that a connector could reach, or null. */
export function connectorForRequest(text) {
  // Quoted, fenced and linked text is material, not the request.
  const request = String(text || '').replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/`[^`]*`/g, ' ').replace(/https?:\/\/\S+/g, ' ').replace(/\S+@\S+\.\w+/g, ' ').replace(/^>.*$/gm, ' ').slice(0, 600);
  // "@gmail" is as plain as it gets, whatever the rest of the sentence says.
  const mentioned = /(?:^|\s)@([a-z][a-z-]*)/gi;
  for (const [, id] of request.matchAll(mentioned)) { const app = CONNECTOR_APPS.find((item) => item.id === id.toLowerCase().replace(/-+$/, '')); if (app) return app; }
  if (!request.trim() || BUILDING.test(request)) return null;
  // A named app wins over "my inbox": an Outlook inbox isn't Gmail.
  const found = compiled.find(({ named }) => named.test(request)) || compiled.find(({ own }) => own?.test(request));
  if (found?.app.id !== 'composio') return found?.app || null;
  const asked = /slack|outlook|hubspot|salesforce|airtable|trello|asana|google contacts/i.exec(request)[0];
  return { ...found.app, asked: asked[0].toUpperCase() + asked.slice(1) };
}

/** An app by the id or name a member used in a connect block. */
export function connectorApp(value) {
  const wanted = String(value || '').trim().toLowerCase();
  return CONNECTOR_APPS.find((app) => app.id === wanted || app.name.toLowerCase() === wanted) || null;
}

const GOOGLE = { gmail: 'gmail', drive: 'google-drive', calendar: 'google-calendar' };
/** The person's own copy of an app: a working one first. */
export function installedConnector(connectors, app) {
  const matches = (connectors || []).filter((item) => !item.managed && !item.builtin && (item.catalogId === app.id || GOOGLE[item.google?.product] === app.id || String(item.name || '').toLowerCase() === app.name.toLowerCase()));
  return matches.find((item) => connectorWorks(item)) || matches[0] || null;
}
export const connectorWorks = (item) => Boolean(item?.enabled) && ['ready', 'untested'].includes(item?.health?.state);

/** What stands between a member and the app: connect | fix | allow | "" (nothing). */
export function connectorGap({ connectors, app, allowed }) {
  const item = installedConnector(connectors, app);
  // Composio reaches the same apps with one sign-in.
  const through = !item && (connectors || []).some((other) => (other.catalogId === 'composio' || /composio/i.test(other.name || '')) && connectorWorks(other));
  if (!item && !through) return 'connect';
  if (item && !connectorWorks(item)) return 'fix';
  return allowed ? '' : 'allow';
}

/** What the member is told once it can go on, so a new turn picks the request up. */
export function continueRequest(app, request) {
  const text = String(request || '').trim();
  return `${app.name} is connected now. ${text ? `Go on with what I asked: ${text.length > 600 ? `${text.slice(0, 599)}…` : text}` : 'Go on.'}`;
}

const WAIT_MS = 7 * 86_400_000;
const KEY = 'autohand-squad.connector-offers';
const read = (storage) => { try { return JSON.parse(storage.getItem(KEY) || '{}') || {}; } catch { return {}; } };
/** "Not now" holds for a week, for this member and app. */
export function offerDeclined(storage, memberId, appId, now = Date.now()) { const at = Number(read(storage)[`${memberId}:${appId}`]); return at > 0 && now - at < WAIT_MS; }
export function declineOffer(storage, memberId, appId, now = Date.now()) {
  const kept = Object.fromEntries(Object.entries(read(storage)).filter(([, at]) => now - Number(at) < WAIT_MS));
  try { storage.setItem(KEY, JSON.stringify({ ...kept, [`${memberId}:${appId}`]: now })); } catch { /* it asks again */ }
}
