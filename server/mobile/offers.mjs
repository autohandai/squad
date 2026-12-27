// Connect an app and allow a folder from a paired phone (host contract 0.21,
// ADR-0367). The same two asks the desktop draws under a reply (ADR-0360,
// ADR-0362), decided by the same words in src/lib, sent as ordinary cards.
//
// Allowing is done here. Signing in to an app needs a browser on this
// computer, so that part waits for the Squad window, like a team does.
import { createHash } from 'node:crypto';
import { connectorApp, connectorForRequest, connectorGap, continueRequest, installedConnector } from '../../src/lib/connector-intent.js';
import { continuationPrompt, foldersNeedingAccess, refusedPaths } from '../../src/lib/folder-access.js';
import { usesConnectors } from '../../src/lib/permission-policy.js';

const DAY = 86_400_000;
const BLOCK = /^[ \t]*```(connect|folder)[^\n]*\n([\s\S]*?)^[ \t]*```[ \t]*$/gm;
const NOT_NOW = { id: 'dismiss', label: 'Not now', role: 'secondary' };
const text = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';

function asked(kind, code) {
  let data; try { data = JSON.parse(code); } catch { return null; }
  const reason = text(data?.reason, 240);
  if (kind === 'connect') { const app = connectorApp(data?.app); return app && { kind, app, reason, own: true }; }
  const path = text(data?.path, 1000);
  return path ? { kind, path, reason, own: true } : null;
}

/** The asks a member wrote as blocks in its reply. */
export function asksIn(reply) {
  return [...String(reply || '').matchAll(BLOCK)].map(([, kind, code]) => asked(kind, code)).filter(Boolean);
}

/** A reply as words: a phone gets the ask as a card, never as JSON. */
export function withoutAsks(reply) {
  const source = String(reply || '');
  if (!source.includes('```')) return source;
  const rest = source.replace(BLOCK, (whole, kind, code) => asked(kind, code) ? '' : whole).replace(/\n{3,}/g, '\n\n').trim();
  if (rest || !source.trim()) return rest;
  const [first] = asksIn(source);
  return first.reason || (first.kind === 'connect' ? `I need ${first.app.name} for this.` : 'I need a folder for this.');
}

export function createPhoneOffers({ bridge, cards, emit, member, requireWritable, requireLocalExecution, sendOn, now = Date.now }) {
  const working = new Map();
  const idFor = (memberId, turn, ask) => `${ask.kind}:${createHash('sha256').update([memberId, turn, ask.app?.id || ask.path].join('\n')).digest('hex').slice(0, 32)}`;
  const connectors = async () => (await bridge.get('/api/connectors'))?.connectors || [];
  const profileOf = id => bridge.get(`/api/control-plane/members/${encodeURIComponent(id)}`);
  const entryApp = entry => ({ ...connectorApp(entry.app), ...(entry.asked ? { asked: entry.asked } : {}) });
  const shape = (id, entry, { title, detail = '', items = [], actions = [] } = {}) => ({
    id, kind: entry.kind, state: entry.state === 'seen' ? 'pending' : entry.state, title: String(title || entry.title).slice(0, 200), detail: String(detail || '').slice(0, 600),
    items, result: entry.state === 'seen' ? null : entry.result || null, actions: entry.state === 'seen' ? actions : [],
  });

  function connectCard(id, entry, name, { gap, item, allowed }) {
    const app = entryApp(entry), wants = app.asked ? `${app.asked} works through ${app.name}` : `${name} can ${app.what}`;
    if (gap === 'allow') return shape(id, entry, { title: `Let ${name} use ${app.name}?`, detail: `${app.name} is connected, but ${name} can’t use your connectors yet. This lets them use all of them.`,
      actions: [{ id: 'allow', label: 'Allow', role: 'primary' }, NOT_NOW] });
    if (gap === 'fix') {
      const off = canTurnOn(item);
      return shape(id, entry, { title: `${app.name} needs a look`, detail: off ? 'It’s connected but switched off.' : `${item?.enabled ? item.health?.message || 'It isn’t answering.' : 'It’s switched off and isn’t answering.'} Fix it in Squad on your computer, in Settings › Connectors.`,
        actions: [{ id: 'allow', label: off ? 'Turn on' : 'It’s fixed, go on', role: 'primary' }, NOT_NOW] });
    }
    return shape(id, entry, { title: `Connect ${app.name}?`,
      detail: `${entry.reason || `${wants} once it’s connected.`} You sign in on your computer. ${allowed ? '' : `${name} will be able to use your connectors, and `}${allowed ? `${name} ` : ''}then goes on with this.`,
      actions: [{ id: 'connect', label: 'Connect on my computer', role: 'primary' }, NOT_NOW] });
  }
  const canTurnOn = item => Boolean(item) && !item.enabled && ['ready', 'untested'].includes(item.health?.state);
  const folderCard = (id, entry, name) => shape(id, entry, { title: `${name} needs a folder outside its own`,
    detail: `${entry.reason ? `${entry.reason} ` : ''}Allow adds it to ${name}’s folders for later too.`, items: [{ title: entry.folder, detail: '' }],
    actions: [{ id: 'allow', label: 'Allow and continue', role: 'primary' }, NOT_NOW] });

  async function gapFor(entry, list, profile) {
    const app = entryApp(entry), allowed = usesConnectors(profile.permissions);
    return { allowed, item: installedConnector(list, app), gap: connectorGap({ connectors: list, app, allowed }) };
  }
  const settle = (id, entry, state, result) => cards.set(id, { ...entry, state, result, desktopApplied: true, decidedAt: new Date(now()).toISOString() });
  const declinedLately = (memberId, app) => cards.entries().some(entry => entry.kind === 'connect' && entry.memberId === memberId && entry.app === app && entry.state === 'declined' && now() - Date.parse(entry.decidedAt) < 7 * DAY);

  /** One at a time per card: a tap, the window and a refresh can all arrive together. */
  function once(id, work) {
    const running = working.get(id) || work().finally(() => working.delete(id));
    working.set(id, running);
    return running;
  }

  /** The app works: let the member use it and send it on, once. */
  async function finishConnect(id, entry) {
    const app = entryApp(entry), profile = await profileOf(entry.memberId);
    if (!usesConnectors(profile.permissions)) await bridge.patch(`/api/control-plane/members/${encodeURIComponent(entry.memberId)}`, { permissions: { connectors: true }, expectedRevision: profile.revision });
    await sendOn(entry.memberId, continueRequest(app, await entryRequest(entry)), id);
    return settle(id, entry, 'done', `${app.name} is ready. ${profile.name} is going on with your request.`);
  }
  // The request is read again when it is needed; the card store keeps no message text.
  let requestOf = async () => '';
  const entryRequest = entry => requestOf(entry.memberId, entry.turn).catch(() => '');

  /** A sign-in the phone sent to this computer: finished, given up, or still open. */
  async function advance(id, entry, { closed = false } = {}) {
    const list = await connectors(), profile = await profileOf(entry.memberId), { gap } = await gapFor(entry, list, profile), app = entryApp(entry);
    if (gap === '' || gap === 'allow') return once(id, async () => { const latest = cards.get(id); return latest.state === 'requested' ? finishConnect(id, latest) : latest; });
    if (closed) return settle(id, entry, 'declined', `${app.name} wasn’t connected. Ask ${profile.name} again when you want to.`);
    if (now() - Date.parse(entry.requestedAt) > DAY) return settle(id, entry, 'expired', `${app.name} wasn’t connected within a day.`);
    return entry;
  }

  async function collect(memberId, name, turns) {
    const found = [], last = turns.at(-1);
    for (const turn of turns) {
      if (!['complete', 'completed', 'done'].includes(turn.status) || !turn.reply) continue;
      const asks = asksIn(turn.reply);
      const add = ask => { const id = idFor(memberId, turn.id, ask); found.push({ turn: turn.id, id, ask, entry: cards.get(id) }); };
      asks.forEach(add);
      if (turn.job || !turn.prompt) continue;
      // What Squad notices by itself, for the newest exchange only, unless the phone already decided it.
      const app = asks.some(ask => ask.kind === 'connect') ? null : connectorForRequest(turn.prompt);
      const paths = asks.some(ask => ask.kind === 'folder') ? [] : refusedPaths(turn.reply, turn.prompt);
      for (const ask of [...(app ? [{ kind: 'connect', app, reason: '' }] : []), ...paths.map(path => ({ kind: 'folder', path, reason: '' }))]) {
        const known = cards.get(idFor(memberId, turn.id, ask));
        if (known ? known.state !== 'seen' || turn === last : turn === last && !(ask.app && declinedLately(memberId, ask.app.id))) add(ask);
      }
    }
    return found;
  }

  return {
    onRequest(read) { requestOf = read; },
    /** Cards per turn. Asks nothing of the bridge when no turn asks for anything. */
    async cardsFor(memberId, name, turns) {
      const found = await collect(memberId, name, turns), byTurn = new Map();
      if (!found.length) return byTurn;
      const open = found.filter(({ entry }) => !entry || ['seen', 'requested'].includes(entry.state));
      let profile = null, list = null, checked = [];
      if (open.length) {
        const paths = [...new Set(open.filter(row => row.ask.kind === 'folder').map(row => row.ask.path))].slice(0, 12);
        [profile, list, checked] = await Promise.all([profileOf(memberId), open.some(row => row.ask.kind === 'connect') ? connectors() : [],
          paths.length ? bridge.post('/api/folders/check', { paths }).then(data => data.folders || []) : []]);
      }
      const shown = new Set();
      for (const { turn, id, ask, entry: known } of found) {
        let entry = known, card = null;
        const base = { kind: ask.kind, state: 'seen', memberId, turn, reason: ask.reason };
        if (ask.kind === 'connect') {
          if (entry?.state === 'requested') entry = await advance(id, entry);
          if (entry && entry.state !== 'seen') card = shape(id, entry);
          else {
            const next = entry || { ...base, app: ask.app.id, ...(ask.app.asked ? { asked: ask.app.asked } : {}), title: `Connect ${ask.app.name}?` };
            const state = await gapFor(next, list, profile);
            if (!state.gap) continue;
            if (!entry) await cards.set(id, next);
            card = connectCard(id, next, name, state);
          }
        } else if (entry && entry.state !== 'seen') card = shape(id, entry, { items: [{ title: entry.folder, detail: '' }] });
        else {
          const [folder] = foldersNeedingAccess(profile, profile.workspace, checked.filter(row => row.given === ask.path && (row.exists || row.suggestion)));
          if (!folder || shown.has(`${turn}\n${folder}`)) continue;
          shown.add(`${turn}\n${folder}`);
          const next = { ...base, folder, title: `${name} needs a folder outside its own` };
          if (entry?.folder !== folder) await cards.set(id, next);
          card = folderCard(id, next, name);
        }
        byTurn.set(turn, [...(byTurn.get(turn) || []), card]);
      }
      return byTurn;
    },
    handles: id => /^(connect|folder):/.test(id),
    async decide(id, action) {
      const entry = cards.get(id);
      if (!entry) throw Error('This request is no longer on the computer.');
      const items = entry.folder ? [{ title: entry.folder, detail: '' }] : [];
      if (entry.state !== 'seen') return shape(id, entry, { items });
      if (action === 'dismiss') return shape(id, await settle(id, entry, 'declined', 'Not now.'), { items });
      if (!['allow', 'connect'].includes(action)) throw Error('Choose Allow or Not now.');
      const recipient = await member(entry.memberId);
      await requireWritable(); await requireLocalExecution(entry.memberId);
      if (entry.kind === 'folder') {
        return shape(id, await once(id, async () => {
          await bridge.post('/api/folders/open', { path: entry.folder });
          const profile = await profileOf(entry.memberId);
          await bridge.post(`/api/control-plane/members/${encodeURIComponent(entry.memberId)}/directories`, { operation: 'add', path: entry.folder, expectedRevision: profile.revision });
          await sendOn(entry.memberId, continuationPrompt(entry.folder), id);
          return settle(id, entry, 'done', `${recipient.name} can use this folder now and is going on.`);
        }), { items });
      }
      const app = entryApp(entry), state = await gapFor(entry, await connectors(), await profileOf(entry.memberId));
      if (state.gap === 'connect') {
        // Set before the window hears of it, so its first read finds it.
        const waiting = await cards.set(id, { ...entry, state: 'requested', requestedAt: new Date(now()).toISOString(), desktopApplied: false, result: `Finish connecting ${app.name} in Squad on your computer. Keep Squad open there.` });
        emit('mobile.decisions.changed');
        return shape(id, waiting);
      }
      if (state.gap === 'fix') {
        if (!canTurnOn(state.item)) throw Error(`${app.name} still isn’t working. ${state.item?.health?.message || 'Open Settings › Connectors in Squad on your computer.'}`);
        await bridge.post(`/api/connectors/${encodeURIComponent(state.item.id)}/enable`, {});
      }
      return shape(id, await once(id, () => finishConnect(id, entry)));
    },
    /** Sign-ins waiting for the Squad window. */
    pending: () => cards.entries().filter(entry => entry.kind === 'connect' && entry.state === 'requested' && now() - Date.parse(entry.requestedAt) < DAY).map(({ id, memberId, app }) => ({ cardID: id, memberId, app })),
    /** One window opens a sign-in; a second one is refused for two minutes. */
    async claim(id) {
      const entry = cards.get(id);
      if (entry?.kind !== 'connect' || entry.state !== 'requested' || (entry.claimedAt && now() - Date.parse(entry.claimedAt) < 120_000)) return false;
      await cards.set(id, { claimedAt: new Date(now()).toISOString() });
      return true;
    },
    /** The window's dialog closed: go on if the app works, otherwise say it didn't. */
    async closed(id) {
      const entry = cards.get(id);
      if (entry?.kind !== 'connect' || entry.state !== 'requested') return entry?.state || '';
      return (await advance(id, entry, { closed: true })).state;
    },
  };
}
