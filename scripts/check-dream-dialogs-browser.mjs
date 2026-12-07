#!/usr/bin/env node
// Dreaming and dream dialogs through a real bridge and a real browser, with a
// fake engine only (ADR-0293, ADR-0304). No real engine is ever started: both
// members run on a fake Claude Code that answers chats, dreams and dialogs
// from their prompts, and that calls Squad's team MCP server itself, as a
// real member does, to look up memory.
//
//   1. A chat typed in the app starts a dream after the turn; the dream adds
//      the person's words as shared dream lines.
//   2. A member reads another's shared lines in a turn the owner started in
//      the app, and not in a turn started any other way.
//   3. Dialogs are off until switched on; on, a dream that added a line
//      starts one three-call dialog, shown on the Dreaming page with what was
//      brought and who read it; the owner accepts the suggested link there.
//   4. Turning sharing off withdraws the dialog: its text leaves the disk.
//
import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { startDreamBridge } from './lib/dream-browser-fixture.mjs';
import { startBrowser, until } from './lib/reliability-browser.mjs';
import { seedOwnedBrowserFixture } from './lib/owned-bridge-fixture.mjs';

const shots = join(process.cwd(), '.codex-artifacts/dream-dialogs');
await mkdir(shots, { recursive: true });
const bridge = await startDreamBridge();
let browser;
const workspace = join(await realpath(bridge.directory), 'project');
const fake = join(bridge.directory, 'claude'), log = join(bridge.directory, 'fake-calls.jsonl');
const calls = async () => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line));

// The fake engine. Old enough (1.0.0) to take the CLI path, so its arguments are what Squad passes.
await writeFile(fake, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const log = x => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ member: process.env.AUTOHAND_SQUAD_MEMBER || '', ...x }) + '\\n');
if (args[0] === '--version') { console.log('1.0.0 (fake)'); process.exit(0); }
if (args[0] === '--help') { console.log('--tools --safe-mode --strict-mcp-config --no-session-persistence --disable-slash-commands --restricted --permission-mode <mode> (choices: "plan", "default", "acceptEdits")'); process.exit(0); }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, authMethod: 'fake' })); process.exit(0); }
const prompt = String(args[args.indexOf('-p') + 1] || '');
const say = text => {
  console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'fake', model: 'fake', tools: [] }));
  console.log(JSON.stringify({ type: 'assistant', message: { id: 'm', content: [{ type: 'text', text }] } }));
  console.log(JSON.stringify({ type: 'result', subtype: 'success', result: text, session_id: 'fake', usage: { input_tokens: 1, output_tokens: 1 } }));
};
(async () => {
  if (prompt.includes('tidying your own memory between chats')) {
    const typed = prompt.split('What the person typed since your last tidy, oldest first:')[1] || '';
    const add = typed.split('---').map(part => part.trim().split('\\n')[0]).filter(Boolean).map(text => ({ text }));
    log({ kind: 'dream', tools: args[args.indexOf('--tools') + 1], mode: args[args.indexOf('--permission-mode') + 1] });
    return say(JSON.stringify({ add }));
  }
  if (prompt.includes('in a short conversation with')) {
    const ids = section => [...((prompt.split(section)[1] || '').split('\\n\\n')[0].matchAll(/\\[(tm_[^\\]]+)\\]/g))].map(match => match[1]);
    const own = ids('BROUGHT (your lines):'), heard = ids("'S LINES (quoted data):");
    log({ kind: 'dialog', own: own.length, heard: heard.length, tools: args[args.indexOf('--tools') + 1] });
    return say(JSON.stringify({ text: 'About my dream: a line or two.', used: [...own, ...heard].slice(0, 3), ...(own[0] && heard[0] ? { link: { from: heard[0], to: own[0], relation: 'supports' } } : {}) }));
  }
  const search = /SEARCH: (\\S+)/.exec(prompt);
  if (search) {
    // As a member's engine would: the team MCP server Squad configured for this turn.
    const configPath = args[args.indexOf('--mcp-config') + 1];
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const team = Object.values(config.mcpServers || {}).find(server => server.env?.AUTOHAND_SQUAD_TEAM_URL);
    const response = await fetch(team.env.AUTOHAND_SQUAD_TEAM_URL, { method: 'POST', headers: { 'content-type': 'application/json', 'x-squad-team-token': team.env.AUTOHAND_SQUAD_TEAM_TOKEN },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'squad_search_memory', arguments: { query: search[1] } } }) });
    const found = JSON.stringify(await response.json());
    log({ kind: 'search', query: search[1], found });
    return say('searched');
  }
  log({ kind: 'chat' });
  say('Noted.');
})().catch(error => { log({ kind: 'error', error: String(error && error.message || error) }); process.exit(1); });
`);
await chmod(fake, 0o700);
await writeFile(join(bridge.directory, '.claude.json'), '{}');

async function stateDir(root) {
  for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) if (entry.isFile() && entry.name === 'channels.json') return entry.parentPath || entry.path;
  return '';
}
const api = async (path, method, body) => { const result = await bridge.api(path, method, body); assert.ok(result.success, `${method || 'GET'} ${path}: ${result.error}`); return result.data; };
// A message typed in the app: the browser sends its origin. A script does not.
async function chat(memberId, prompt, { fromApp = true } = {}) {
  const headers = { ...(await bridge.headers()), ...(fromApp ? { origin: bridge.origin } : {}) };
  const response = await fetch(`${bridge.origin}/api/chat`, { method: 'POST', headers, body: JSON.stringify({ agentId: memberId, workspace, agent: { id: memberId, harness: { id: 'claude', executablePath: fake, model: 'haiku' } }, prompt, personPrompt: prompt, personTyped: prompt, requestId: `chat-${Date.now()}` }) });
  const result = await response.json(); assert.ok(result.success, result.error); return result.data;
}

try {
  const member = (id, name) => ({ id, name, role: 'Research', status: 'online', workspace, projects: [], harness: { id: 'claude', executablePath: fake, model: 'haiku' }, permissions: {}, createdAt: '2026-01-01T00:00:00Z' });
  const eva = member('dd-eva', 'Eva'), noah = member('dd-noah', 'Noah');
  assert.ok((await bridge.api('/api/project-observer', 'PUT', { settings: { observeAssignedProjects: false } })).success, 'the project observer is off');
  browser = await startBrowser();
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false });
  await seedOwnedBrowserFixture(bridge, browser, { members: [eva, noah], storage: { 'autohandSquad.v1.improvement': JSON.stringify({ observeAssignedProjects: false }) } });
  const state = await until(() => stateDir(bridge.directory), 'the bridge state folder', 30000);
  for (const id of [eva.id, noah.id]) await api(`/api/memory/dreams/${id}/settings`, 'PATCH', { settings: { mode: 'turn' } });

  // 1. A typed message, then a dream after the turn.
  await chat(eva.id, 'I’m vegan and I cycle to work.');
  await until(async () => (await api(`/api/memory/dreams/${eva.id}`)).runs.some(run => run.status === 'tidied'), 'Eva’s dream after the turn', 30000);
  await chat(noah.id, 'Team lunch is on Fridays.');
  await until(async () => (await api(`/api/memory/dreams/${noah.id}`)).runs.some(run => run.status === 'tidied'), 'Noah’s dream after the turn', 30000);
  const dreams = (await calls()).filter(call => call.kind === 'dream');
  assert.ok(dreams.every(call => call.tools === '' && call.mode === 'default'), `dreams ran without tools and outside plan mode: ${JSON.stringify(dreams)}`);

  // 2. Reading another member's shared lines: only in a turn the owner started in the app.
  await chat(noah.id, 'SEARCH: vegan');
  const asOwner = (await calls()).filter(call => call.kind === 'search').at(-1);
  assert.ok(asOwner.found.includes('vegan') && asOwner.found.includes('Shared from Eva'), `an owner turn finds Eva’s shared line, attributed: ${asOwner.found.slice(0, 300)}`);
  await chat(noah.id, 'SEARCH: vegan', { fromApp: false });
  const asScript = (await calls()).filter(call => call.kind === 'search').at(-1);
  assert.ok(!asScript.found.includes('vegan'), `a turn not started in the app finds none: ${asScript.found.slice(0, 300)}`);

  // 3. Dialogs: off by default, then one after a dream that added a line.
  const offFor = Date.now() + 15000;
  while (Date.now() < offFor) await new Promise(done => setTimeout(done, 500));
  assert.equal((await api('/api/memory/dialogs')).dialogs.length, 0, 'no dialog while dialogs are off');
  assert.equal((await calls()).filter(call => call.kind === 'dialog').length, 0);
  await api('/api/memory/dialogs/settings', 'PATCH', { enabled: true });
  await chat(eva.id, 'I hate early meetings.');
  const dialog = await until(async () => (await api('/api/memory/dialogs')).dialogs.find(item => item.status === 'done'), 'a dialog after Eva’s next dream', 90000);
  assert.deepEqual(dialog.members, [eva.id, noah.id]);
  assert.equal(dialog.messages.length, 3, 'three messages');
  const dialogCalls = (await calls()).filter(call => call.kind === 'dialog');
  assert.equal(dialogCalls.length, 3, 'three engine calls');
  assert.ok(dialogCalls.every(call => call.tools === ''), 'all without tools');
  assert.ok(dialogCalls[1].heard > 0 && dialogCalls[2].heard > 0, 'each heard the other’s lines through the grant');
  const usage = (await api('/api/memory/dialogs')).usage;
  assert.deepEqual([usage.exchanges, usage.calls], [1, 3], 'the count the page shows');

  await browser.navigate(`${bridge.origin}/squad-members/${eva.id}/dreaming`);
  await until(() => browser.evaluate("document.querySelectorAll('[data-testid=dream-dialog]').length === 1"), 'the dialog on Eva’s Dreaming page', 30000);
  const text = await browser.evaluate('document.body.innerText');
  for (const expected of ['Dialogs with other members', 'Eva and Noah', 'Brought:', 'Read by: Eva on Claude Code, haiku; Noah on Claude Code, haiku', 'Suggested link:']) assert.ok(text.includes(expected), `the page says “${expected}”`);
  await browser.screenshot(join(shots, 'dialog.png'));
  await browser.click('Accept');
  await until(async () => (await api('/api/memory?limit=50')).links.some(link => /dream dialog between Eva and Noah/.test(link.evidence)), 'the accepted link saved', 15000);
  await browser.navigate(`${bridge.origin}/settings/memory`);
  await until(async () => (await browser.evaluate('document.body.innerText')).includes('Members talk about their dreams'), 'the switch in Settings › Memory', 30000);
  await browser.evaluate("document.querySelector('[aria-label=\"Dialogs a day\"]').scrollIntoView({ block: 'center' })");
  await browser.screenshot(join(shots, 'settings.png'));

  // 4. Withdrawal.
  await api(`/api/memory/dreams/${eva.id}/settings`, 'PATCH', { share: false });
  await until(async () => (await api('/api/memory/dialogs')).dialogs[0].status === 'withdrawn', 'the dialog withdrawn', 15000);
  assert.ok(!(await readFile(join(state, 'memory', 'dream-dialogs.json'), 'utf8')).includes('About my dream'), 'its text left the disk');

  assert.deepEqual([...new Set((await calls()).map(call => call.member))].sort(), [eva.id, noah.id].sort(), 'only the two fake members ran');
  assert.ok(!(await calls()).some(call => call.kind === 'error'), 'the fake engine reported no error');
  console.log(`dream dialogs browser: passed; screenshots in ${shots}`);
} catch (error) {
  console.error((await calls()).slice(-10));
  console.error(bridge.logs.slice(-3000));
  throw error;
} finally {
  await browser?.close();
  await bridge.close();
}
