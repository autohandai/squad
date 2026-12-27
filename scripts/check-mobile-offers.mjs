// Connect an app and allow a folder from the phone (contract 0.21, ADR-0367):
// the real bridge and phone packets, a fixture engine, and the real window for
// the sign-in, with a fixture registry and MCP server.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startMobileFixture } from './lib/mobile-fixture.mjs';
import { seedOwnedBrowserFixture } from './lib/owned-bridge-fixture.mjs';
import { startBrowser, until } from './lib/reliability-browser.mjs';
import { openPacket, sealPacket } from '../server/mobile/protocol.mjs';
import { asksIn, withoutAsks } from '../server/mobile/offers.mjs';

const block = (kind, data) => `\`\`\`${kind}\n${JSON.stringify(data)}\n\`\`\``;
assert.equal(withoutAsks(`First.\n\n${block('connect', { app: 'gmail' })}\n\nThen.`), 'First.\n\nThen.');
assert.equal(withoutAsks(block('folder', { path: '~/a', reason: 'The notes.' })), 'The notes.', 'a reply that is only an ask still says something');
assert.equal(withoutAsks(block('connect', { app: 'nothing-known' })), block('connect', { app: 'nothing-known' }), 'an unknown app stays as written');
assert.equal(withoutAsks('```js\nconnect()\n```'), '```js\nconnect()\n```');
assert.equal(asksIn('```connect\nnot json\n```').length, 0);

let origin = '';
const fixture = createServer(async (req, res) => {
  let data = ''; for await (const part of req) data += part;
  const url = new URL(req.url, origin), json = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
  const server = { name: 'com.notion/mcp', title: 'Notion', description: 'Fixture workspace.', version: '1.0.1', remotes: [{ type: 'streamable-http', url: `${origin}/mcp` }] };
  if (url.pathname === '/registry/v0/servers') return json(200, { servers: [{ server }], metadata: { count: 1 } });
  if (url.pathname.startsWith('/registry/v0/servers/')) return json(200, { server });
  if (url.pathname !== '/mcp') return json(404, {});
  if (req.method !== 'POST') return json(req.method === 'DELETE' ? 200 : 405, {});
  const message = JSON.parse(data);
  if (message.id === undefined) { res.writeHead(202); return res.end(); }
  return json(200, { jsonrpc: '2.0', id: message.id, result: message.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } } : message.method === 'tools/list' ? { tools: [{ name: 'notion_search', description: 'Search', inputSchema: { type: 'object' } }] } : {} });
});
await new Promise(done => fixture.listen(0, '127.0.0.1', done)); origin = `http://127.0.0.1:${fixture.address().port}`;
const vault = join(process.env.TMPDIR || '/tmp', `squad-offers-${randomUUID()}.key`);
const { bridge, member, counter } = await startMobileFixture({ env: { AUTOHAND_SQUAD_MCP_REGISTRY_URL: `${origin}/registry/v0/servers`, AUTOHAND_SQUAD_VAULT_KEY_SOURCE: 'file', AUTOHAND_SQUAD_VAULT_KEY_FILE: vault } });
let browser;
try {
  await mkdir(join(member.workspace, '..', 'notes'), { recursive: true });
  assert.equal((await bridge.api('/api/mobile/config', 'PUT', { enabled: true, local: true, relay: false, tunnel: false, endpoint: '', port: 0 })).success, true);
  const offer = JSON.parse(Buffer.from(new URL((await bridge.api('/api/mobile/pair', 'POST', {})).data.link).searchParams.get('data'), 'base64url').toString());
  const endpoint = `http://127.0.0.1:${new URL(offer.endpoint).port}/v1/mobile`, deviceID = randomUUID(), key = randomBytes(32), pairKey = Buffer.from(offer.secret, 'base64');
  async function phone(command, parameters = {}, { pair = false, id = randomUUID() } = {}) {
    const secret = pair ? pairKey : key;
    const packet = sealPacket({ issuedAt: Date.now() / 1000, command, parameters }, secret, { kind: pair ? 'pair' : 'device', computerID: offer.computerID, peerID: pair ? offer.pairingID : deviceID, requestID: id }, 'request');
    return openPacket(await (await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(packet) })).json(), secret, 'response');
  }
  await phone('pair.claim', { deviceID, deviceName: 'Offers iPhone', deviceKey: key.toString('base64') }, { pair: true });
  assert.equal((await bridge.api('/api/mobile/approve', 'POST', { pairingID: offer.pairingID, code: (await bridge.api('/api/mobile/status')).data.pending.code })).success, true);
  assert.ok((await phone('snapshot')).data.capabilities.includes('offers'));
  const turns = async () => { const reply = await phone('conversation', { memberID: member.id }); assert.equal(reply.ok, true, reply.error); return reply.data.turns; };
  const asked = async (words, kind) => {
    assert.equal((await phone('message', { memberID: member.id, text: words })).ok, true);
    return until(async () => { const turn = (await turns()).findLast(row => row.prompt === words); const card = turn?.cards?.find(row => row.kind === kind); return card && { turn, card }; }, `${kind} card for “${words}”`, 30000);
  };
  const act = (card, action, options) => phone('card.act', { cardID: card.id, action }, options);
  const args = async () => readFile(`${counter}.args`, 'utf8');
  const profile = async () => (await bridge.api(`/api/control-plane/members/${member.id}`)).data;

  // A folder: allowed on the phone, given to the member, and the member goes on once.
  const folder = await asked('ASK_FOLDER please', 'folder');
  assert.equal(folder.turn.reply, 'Your notes are there.', 'no JSON reaches the phone');
  assert.deepEqual(folder.card.actions.map(row => row.id), ['allow', 'dismiss']); assert.match(folder.card.items[0].title, /\/notes$/);
  const tap = randomUUID(), allowed = await act(folder.card, 'allow', { id: tap });
  assert.equal(allowed.ok, true, allowed.error); assert.equal(allowed.data.card.state, 'done');
  assert.deepEqual((await act(folder.card, 'allow', { id: tap })).data, allowed.data, 'a retry is the stored answer');
  assert.equal((await act(folder.card, 'dismiss')).data.card.state, 'done', 'a decided card stays decided');
  assert.ok((await profile()).projects.some(row => row.path === folder.card.items[0].title));
  await until(async () => (await turns()).some(turn => turn.prompt.startsWith('You now have access to') && turn.reply === 'Going on.'), 'the member goes on', 30000);
  assert.equal((await args()).match(/You now have access to/g).length, 1, 'once');
  assert.equal((await turns()).find(turn => turn.id === folder.turn.id).cards[0].state, 'done', 'the card remembers');

  // Not now.
  const later = await asked('ASK_NOTION later', 'connect');
  assert.equal(later.turn.reply, 'I need your workspace first.'); assert.match(later.card.detail, /roadmap is in Notion.*sign in on your computer/);
  assert.equal((await act(later.card, 'dismiss')).data.card.state, 'declined');

  // An app: the phone asks, the window on the computer signs in, the member goes on.
  browser = await startBrowser(); await seedOwnedBrowserFixture(bridge, browser);
  await browser.navigate(`${bridge.origin}/settings/system`);
  const has = (code, label) => until(() => browser.evaluate(`!!(${code})`), label, 30000);
  const dialog = `document.querySelector('[data-testid=connector-install-dialog]')`, press = label => browser.evaluate(`[...${dialog}.querySelectorAll('button')].find(node => node.textContent.trim() === '${label}').click()`);
  await has(`document.body.innerText.includes('Settings')`, 'the window');
  const given = await asked('ASK_NOTION for the plan', 'connect');
  const waiting = await act(given.card, 'connect');
  assert.equal(waiting.data.card.state, 'requested', waiting.error); assert.match(waiting.data.card.result, /Finish connecting Notion in Squad on your computer/);
  await has(`${dialog}?.textContent.includes('Notion')`, 'the sign-in opens on the computer');
  await browser.screenshot('.codex-artifacts/phone-offers/window.png');
  await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  const state = card => turns().then(rows => rows.flatMap(row => row.cards || []).find(row => row.id === card.id));
  await until(async () => (await state(given.card)).state === 'declined', 'closing it without connecting is said on the phone', 15000);
  assert.match((await state(given.card)).result, /wasn’t connected/);

  const again = await asked('ASK_NOTION again', 'connect');
  assert.equal((await act(again.card, 'connect')).data.card.state, 'requested');
  await has(`${dialog}?.textContent.includes('Notion')`, 'it opens again'); await press('Add');
  await has(`${dialog}?.textContent.includes('is ready')`, 'Notion works'); await press('Done');
  await until(async () => (await state(again.card)).state === 'done', 'the phone hears that it works', 20000);
  await until(async () => (await turns()).some(turn => turn.prompt.startsWith('Notion is connected now. Go on with what I asked: ASK_NOTION again') && turn.reply === 'Going on.'), 'the request goes back', 30000);
  assert.equal((await args()).match(/Notion is connected now/g).length, 1, 'once');
  assert.equal((await profile()).permissions.modes['mcp.connectors'], 'allow');

  // Connected, but this member may not use connectors: one tap, no computer needed.
  const current = await profile();
  assert.equal((await bridge.api(`/api/control-plane/members/${member.id}`, 'PATCH', { permissions: { connectors: false }, expectedRevision: current.revision })).success, true);
  const let_ = await asked('ASK_NOTION once more', 'connect');
  assert.match(let_.card.title, /^Let Eva use Notion\?$/);
  assert.equal((await act(let_.card, 'allow')).data.card.state, 'done');
  assert.equal((await profile()).permissions.modes['mcp.connectors'], 'allow');

  // What Squad notices by itself, from the person's words.
  const noticed = await asked('Search Figma for the new icons', 'connect');
  assert.match(noticed.card.title, /Connect Figma\?/);
  assert.equal((await act(noticed.card, 'dismiss')).ok, true);
  assert.equal((await phone('message', { memberID: member.id, text: 'Search Figma for the logo' })).ok, true);
  const quiet = await until(async () => (await turns()).find(turn => turn.prompt === 'Search Figma for the logo' && turn.reply), 'the next reply', 30000);
  assert.equal(quiet.cards, undefined, 'Not now holds for a week');
  assert.deepEqual(browser.errors, []);
  console.log('PASS phone offers: folder allowed, app connected through the computer, given up, allowed for a member, noticed and put away. Each request went back once.');
} catch (error) { await browser?.screenshot('.codex-artifacts/phone-offers/failure.png').catch(() => {}); console.error(bridge.logs?.slice(-1500)); throw error; } finally { await browser?.close(); await bridge.close(); fixture.close(); }
