// "Search Notion for the roadmap" with no Notion connected (ADR-0360): the
// chat offers it, one Connect adds it and lets the member use it, and the
// request goes back to the member. Controlled engine, a fixture registry and
// MCP server; a real bridge and browser.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startBridge, startBrowser, until } from './lib/reliability-browser.mjs';
import { seedOwnedBrowserFixture } from './lib/owned-bridge-fixture.mjs';

const shots = '.codex-artifacts/connector-offers';
let origin = '';
const body = (req) => new Promise((done) => { let data = ''; req.on('data', (part) => { data += part; }); req.on('end', () => done(data)); });
const fixture = createServer(async (req, res) => {
  const url = new URL(req.url, origin), json = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
  const server = { name: 'com.notion/mcp', title: 'Notion', description: 'Fixture workspace.', version: '1.0.1', remotes: [{ type: 'streamable-http', url: `${origin}/mcp` }] };
  if (url.pathname === '/registry/v0/servers') return json(200, { servers: [{ server }], metadata: { count: 1 } });
  if (url.pathname.startsWith('/registry/v0/servers/')) return json(200, { server });
  if (url.pathname !== '/mcp') return json(404, {});
  if (req.method === 'DELETE') return json(200, {});
  if (req.method === 'GET') return json(405, {});
  const request = JSON.parse(await body(req));
  if (request.id === undefined) { res.writeHead(202); return res.end(); }
  return json(200, { jsonrpc: '2.0', id: request.id, result: request.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } } : request.method === 'tools/list' ? { tools: [{ name: 'notion_search', description: 'Search', inputSchema: { type: 'object' } }] } : {} });
});
await new Promise((done) => fixture.listen(0, '127.0.0.1', done)); origin = `http://127.0.0.1:${fixture.address().port}`;

const bridge = await startBridge({ prepare: async (directory) => {
  const entry = join(directory, 'offer-sdk.mjs');
  await mkdir(join(directory, 'home', 'workspace'), { recursive: true });
  await writeFile(entry, [
    "import{appendFileSync}from'node:fs';",
    'export class AutohandSDK{constructor(options){this.options=options;}async start(){}',
    `async *streamPrompt(input){const text=typeof input==='string'?input:input?.message||JSON.stringify(input);appendFileSync(${JSON.stringify(join(directory, 'prompts.jsonl'))},JSON.stringify(text)+'\\n');`,
    "const content=text.includes('is connected now')?'Found the roadmap.':text.includes('payments')?'I need Stripe for that.\\n\\n```connect\\n{\"app\":\"stripe\",\"reason\":\"So I can look up the payments.\"}\\n```':'I have no Notion tool.';yield{type:'message_end',content};yield{type:'agent_end'};}",
    'async interrupt(){}async close(){}}',
  ].join('\n'));
  return { HOME: join(directory, 'home'), USERPROFILE: join(directory, 'home'), AUTOHAND_AGENT_SDK_ENTRY: entry, AUTOHAND_AGENT_SDK_DIR: directory, AUTOHAND_SQUAD_MCP_REGISTRY_URL: `${origin}/registry/v0/servers`, AUTOHAND_SQUAD_VAULT_KEY_SOURCE: 'file', AUTOHAND_SQUAD_VAULT_KEY_FILE: join(directory, 'vault.key') };
} });
let browser;
try {
  const workspace = join(bridge.directory, 'home', 'workspace');
  const ana = { id: 'ana', name: 'Ana', role: 'Researcher', status: 'online', workspace, projects: [{ path: workspace }], harness: { id: 'autohand' }, permissions: { permissionMode: 'unrestricted', modes: { 'mcp.connectors': 'ask' } } };
  browser = await startBrowser(); await seedOwnedBrowserFixture(bridge, browser, { members: [ana] });
  await browser.navigate(`${bridge.origin}/ana`);
  const has = (code, label) => until(() => browser.evaluate(`!!(${code})`), label, 30000);
  const say = async (text) => {
    await has(`document.querySelector('.chat-writing-surface textarea')`, 'the composer');
    await browser.fill('.chat-writing-surface textarea', text);
    await browser.evaluate(`document.querySelector('.chat-writing-surface').closest('form').requestSubmit()`);
  };
  const card = `document.querySelector('[data-testid=connector-offer]')`;
  await say('Search Notion for the roadmap');
  await has(`${card}?.dataset.app === 'notion'`, 'the offer appears by itself');
  assert.equal(await browser.evaluate(`${card}.dataset.gap`), 'connect'); await has(`document.body.innerText.includes('I have no Notion tool.')`, 'the message was not held back');
  await has(`document.querySelector('.chat-writing-surface textarea').value === ''`, 'the composer is empty again');
  await browser.screenshot(`${shots}/offer.png`);
  await browser.evaluate(`[...${card}.querySelectorAll('button')].find((node) => node.textContent === 'Connect').click()`);
  const dialog = `document.querySelector('[data-testid=connector-install-dialog]')`, press = (label) => browser.evaluate(`[...${dialog}.querySelectorAll('button')].find((node) => node.textContent.trim() === '${label}').click()`);
  await has(`${dialog}?.textContent.includes('Notion')`, 'the install dialog'); await press('Add'); await has(`${dialog}?.textContent.includes('is ready')`, 'Notion works'); await press('Done');
  await has(`document.body.innerText.includes('Found the roadmap.')`, 'the member went on with the request');
  const prompts = await readFile(join(bridge.directory, 'prompts.jsonl'), 'utf8');
  assert.match(prompts, /Notion is connected now\. Go on with what I asked: Search Notion for the roadmap/); assert.equal(prompts.match(/is connected now/g).length, 1, 'once');
  await until(async () => (await bridge.api('/api/channels')).data.agentChannelAccess.ana?.agent?.permissions?.modes?.['mcp.connectors'] === 'allow', 'Ana may use connectors');
  assert.equal(await browser.evaluate(`!!${card}`), false, 'nothing is missing now');

  await say('Look up the payments from last week');
  await has(`${card}?.dataset.app === 'stripe'`, 'the member asks for an app itself'); assert.match(await browser.evaluate(`${card}.innerText`), /So I can look up the payments/);
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  assert.equal(await browser.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), true); await browser.screenshot(`${shots}/asked-narrow.png`);
  await browser.evaluate(`[...${card}.querySelectorAll('button')].find((node) => node.textContent === 'Not now').click()`); await has(`!${card}`, 'Not now puts it away');
  assert.deepEqual(browser.errors, []);
  console.log('PASS connector offers: offered from the words, connected in the chat, permission given, request resumed once, and asked for by the member itself.');
} catch (error) { await browser?.screenshot(`${shots}/failure.png`).catch(() => {}); throw error; } finally { await browser?.close(); await bridge.close(); fixture.close(); }
