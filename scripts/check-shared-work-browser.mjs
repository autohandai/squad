#!/usr/bin/env node
// The Memory page for a squad that works together (ADR-0368), against a real
// isolated bridge and browser: 22 members in three rooms, memories learnt in
// a channel, copies, older private lines, and dreams that changed something.
// Screenshots land in .codex-artifacts/shared-work/.
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startDreamBridge } from './lib/dream-browser-fixture.mjs';
import { startBrowser, until } from './lib/reliability-browser.mjs';
import { seedOwnedBrowserFixture } from './lib/owned-bridge-fixture.mjs';

const shots = join(process.cwd(), '.codex-artifacts/shared-work');
await mkdir(shots, { recursive: true });
const bridge = await startDreamBridge();
let browser;
const names = ['Mara', 'Priya', 'Jonas', 'Pippa', 'Thiago', 'Wren', 'Iris', 'Eva', 'Kai', 'Noah', 'Nova', 'Tama', 'Lena', 'Otis', 'Ravi', 'Sana', 'Hugo', 'Bea', 'Finn', 'Maya', 'Theo', 'Zoe'];
const members = names.map((name, index) => ({ id: name.toLowerCase(), name, role: index % 2 ? 'Writer' : 'Engineer', status: 'online', workspace: '', projects: [], harness: { id: 'claude' }, permissions: {}, createdAt: '2026-01-01T00:00:00Z',
  memory: name === 'Mara' ? [{ id: 'm1', text: 'Team: Priya and Jonas draft, and Mara edits.' }] : index > 4 ? [{ id: `n${index}`, text: `${name} keeps a short log of open questions.` }] : [] }));
async function api(path, method, body) { const result = await bridge.api(path, method, body); assert(result.success, `${method || 'GET'} ${path}: ${result.error}`); return result.data; }
const evaluate = code => browser.evaluate(code);
const text = () => evaluate("document.querySelector('[data-testid=\"memory-page\"]')?.innerText||''");
const seen = (value, label = value) => until(async () => (await text()).includes(value), label, 15000);
const press = async (key, code = key) => { for (const type of ['keyDown', 'keyUp']) await browser.send('Input.dispatchKeyEvent', { type, key, code, ...(key === '/' && type === 'keyDown' ? { text: '/' } : {}), windowsVirtualKeyCode: { Escape: 27, '/': 191, Enter: 13, ArrowDown: 40 }[key] }); };
const button = async (label, within = '[data-testid="memory-page"]') => { await until(() => evaluate(`(()=>{const item=[...document.querySelectorAll(${JSON.stringify(`${within} button, ${within} summary`)})].find(item=>item.textContent.trim()===${JSON.stringify(label)}&&!item.disabled);if(!item)return false;item.click();return true;})()`), `button ${label}`); };
const tab = label => evaluate(`[...document.querySelectorAll('[role=tab]')].find(item=>item.textContent.trim()===${JSON.stringify(label)}).click()`);
async function choose(label, option) {
  await until(() => evaluate(`Boolean(document.querySelector('[role=combobox][aria-label=${JSON.stringify(label)}]'))`), label);
  await evaluate(`document.querySelector('[role=combobox][aria-label=${JSON.stringify(label)}]').click()`);
  await until(() => evaluate(`[...document.querySelectorAll('[role=option]')].some(item=>item.textContent.trim()===${JSON.stringify(option)})`), `option ${option}`);
  await evaluate(`[...document.querySelectorAll('[role=option]')].find(item=>item.textContent.trim()===${JSON.stringify(option)}).focus()`);
  await press('Enter');
}
const memoryNamed = async value => (await api('/api/memory')).records.find(item => item.text === value);
try {
  for (const member of members) await api(`/api/members/${member.id}/channel-access`, 'PUT', { agent: member, profile: '' });
  const channels = [
    { id: 'writing', name: 'writing-room', memberIds: ['mara', 'priya', 'jonas', 'pippa'] },
    { id: 'platform', name: 'platform', memberIds: ['thiago', 'iris', 'kai', 'noah'] },
    { id: 'launch', name: 'launch', memberIds: ['mara', 'thiago', 'nova'] },
  ];
  const now = new Date().toISOString();
  for (const channel of channels) await api('/api/channels', 'POST', { description: '', createdAt: now, ...channel });

  const learn = (memberId, channelId, value) => api('/api/memory', 'POST', { text: value, scope: 'member', memberId, channelId });
  await learn('mara', 'writing', 'Drafts are due on Thursdays.');
  await learn('priya', 'writing', 'Release notes name the person who asked.');
  await api('/api/memory', 'POST', { text: 'Every guide opens with the command.', scope: 'member', memberId: 'jonas' });
  await learn('thiago', 'platform', 'Deploys need two reviewers.');
  await learn('iris', 'platform', 'Migrations ship before the code that uses them.');
  await learn('nova', 'launch', 'The launch film is ninety seconds.');
  for (const memberId of ['kai', 'noah']) await api('/api/memory', 'POST', { text: 'Staging resets every Monday.', scope: 'member', memberId });
  await api('/api/memory', 'POST', { text: 'We write in British English.', scope: 'team' });
  const entries = await readdir(bridge.directory, { withFileTypes: true, recursive: true });
  const channelFile = entries.find(entry => entry.isFile() && entry.name === 'channels.json');
  const state = channelFile.parentPath || channelFile.path;
  const drafted = await memoryNamed('Drafts are due on Thursdays.');
  // Only a member's own turn records where a line was learnt, so the fixture writes that.
  const teamFile = join(state, 'team.json'), team = JSON.parse(await readFile(teamFile, 'utf8'));
  for (const entry of team.memory) if (/^(Drafts|Every guide)/.test(entry.text)) entry.origin = { channelId: 'writing', threadId: 't1', channelName: 'writing-room' };
  await writeFile(teamFile, JSON.stringify(team), { mode: 0o600 });
  await mkdir(join(state, 'memory', 'dreams'), { recursive: true });
  const at = minutes => new Date(Date.now() - minutes * 60_000).toISOString();
  const run = { id: 'd1', at: at(20), trigger: 'idle', engine: 'claude', status: 'tidied', messages: 2, removed: [], changed: [], noted: [], rejected: [] };
  await writeFile(join(state, 'memory', 'dreams', 'mara.json'), JSON.stringify({ version: 1, settings: null, checkpoint: at(20), notes: {}, runs: [
    { ...run, added: [{ text: drafted.text, channelName: 'writing-room' }], undo: [{ kind: 'add', id: drafted.id, text: drafted.text }] },
    { ...run, id: 'd0', at: at(300), status: 'nothing', added: [] } ] }), { mode: 0o600 });
  await writeFile(join(state, 'memory', 'dreams', 'kai.json'), JSON.stringify({ version: 1, settings: null, checkpoint: at(20), failures: { count: 3, at: at(5), lastAt: at(5), engine: 'claude|', reason: 'Claude is overloaded.' }, notes: {}, runs: [{ ...run, id: 'k1', at: at(5), status: 'failed', added: [], error: 'Claude is overloaded.' }] }), { mode: 0o600 });

  browser = await startBrowser({ disableBackForwardCache: true });
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
  await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  await seedOwnedBrowserFixture(bridge, browser);
  await browser.navigate(`${bridge.origin}/memory`);
  await until(() => evaluate("document.querySelectorAll('[data-memory-node]').length>30"), 'the graph draws', 30000);

  // The graph: faces, one colour each, who shares with whom, readable names.
  await until(() => evaluate("document.querySelectorAll('[data-memory-face]').length===22"), 'every member has its own face');
  assert.equal(await evaluate("new Set([...document.querySelectorAll('[data-memory-node^=\"cluster:\"] circle')].map(item=>item.getAttribute('stroke')||item.getAttribute('fill'))).size>=22"), true, 'no two members share a colour');
  assert.ok(await evaluate("document.querySelectorAll('[data-shared-link]').length")>= 11, 'members who share memories are joined');
  assert.ok(await evaluate("Math.min(...[...document.querySelectorAll('.memory-node-label')].filter(item=>item.textContent.includes('Mara')).map(item=>item.getBoundingClientRect().height))") >= 11, 'names stay readable with the whole squad in view');
  assert.match(await text(), /memories: 1 read by everyone, 6 by some members/);
  await browser.screenshot(join(shots, 'graph-light.png'));
  await choose('Group graph by', 'Channel');
  await until(() => evaluate("Boolean(document.querySelector('[data-memory-node=\"cluster:writing\"]')&&document.querySelector('[data-memory-node=\"cluster:__nowhere\"]'))"), 'grouped by channel');
  await browser.screenshot(join(shots, 'graph-channels.png'));
  assert.match(await evaluate('location.search'), /by=channel/, 'the address keeps the view');

  // Who can read it, and why.
  await tab('List'); await until(() => evaluate("document.querySelectorAll('[data-memory-row]').length>10"), 'the list');
  await browser.screenshot(join(shots, 'list.png'));
  assert.ok((await text()).includes('also kept by'), 'copies are one row');
  await evaluate(`document.querySelector('[data-memory-row=${JSON.stringify(drafted.id)}]').click()`);
  await seen('Mara, and the other members of #writing-room.'); await seen('Learnt in #writing-room');
  await browser.screenshot(join(shots, 'inspector.png'));
  await button('Keep private to Mara'); await seen('Only Mara.');
  assert.equal((await memoryNamed(drafted.text)).keepPrivate, true);
  await button('Share with a channel or group'); await evaluate("document.querySelector('[role=switch][aria-label=\"Share with #writing-room\"]').click()");
  await seen('Mara, and the other members of #writing-room.');
  await press('Escape'); await until(() => evaluate("!document.querySelector('aside[aria-label=\"Memory details\"]')"), 'Esc closes the memory');

  // Search, filters, sort.
  await press('/'); assert.equal(await evaluate("document.activeElement.getAttribute('aria-label')"), 'Search collective memory', '/ goes to search');
  await browser.fill('input[aria-label="Search collective memory"]', 'reviewers'); await until(() => evaluate("document.querySelector('[data-memory-row] mark')?.textContent==='reviewers'"), 'matches are marked');
  await evaluate("document.querySelector('[aria-label=\"Clear every filter\"]').click()");
  await choose('Filter by who reads it', 'Some members'); await until(() => evaluate("document.querySelectorAll('[data-memory-row]').length===6"), 'only what some members read');
  await browser.navigate(`${bridge.origin}/memory?view=list&channel=platform`); await until(() => evaluate("document.querySelectorAll('[data-memory-row]').length===2"), 'a link opens one channel');
  await evaluate("document.querySelector('[aria-label=\"Clear every filter\"]').click()");
  await until(() => evaluate("document.querySelectorAll('[data-memory-row]').length>10"), 'everything again');
  await choose('Sort memories', 'By title'); await until(() => evaluate("document.querySelector('[data-memory-row]').innerText.startsWith('Bea')"), 'sorted by title');

  // Several at once, copies, forget and undo.
  const pick = title => evaluate(`document.querySelector('[role=checkbox][aria-label^=${JSON.stringify(`Choose: ${title}`)}]').click()`);
  await pick('Staging resets'); await seen('2 chosen'); await browser.screenshot(join(shots, 'chosen.png'));
  await button('Combine'); await until(async () => (await api('/api/memory')).records.filter(item => item.text.startsWith('Staging')).length === 1, 'copies become one');
  await pick('Every guide'); await seen('1 chosen'); await button('Forget'); await button('Confirm: forget 1'); await seen('Forgot 1 memory.');
  assert.equal(await memoryNamed('Every guide opens with the command.'), undefined);
  await button('Undo'); await seen('It is back.'); assert.equal((await memoryNamed('Every guide opens with the command.')).origin.channelId, 'writing', 'with where it was learnt');

  // An older private line that reads like the channel's work.
  await seen('looks like #writing-room’s work'); assert.equal((await memoryNamed(members[0].memory[0].text)).workReaders?.length || 0, 0, 'suggested, not shared');
  await button('Share with #writing-room'); await until(async () => (await memoryNamed(members[0].memory[0].text)).workReaders?.length === 3, 'shared by the person');

  // A new memory for a channel.
  await browser.click('Add memory'); await browser.fill('textarea[aria-label="New memory"]', 'Platform reviews happen at ten.');
  await choose('New memory scope', 'A channel or group'); await choose('New memory channel', '#platform'); await seen('and everyone in #platform reads it'); await browser.click('Save memory');
  await until(async () => (await memoryNamed('Platform reviews happen at ten.'))?.workReaders?.length === 3, 'saved for the channel');

  // Dreaming.
  await tab('Dreaming'); await seen('What dreams changed'); await seen('Mara · Tidied'); await seen('Kai · Could not tidy'); await seen('Claude is overloaded'); await seen('1 more dream read what you typed');
  await browser.screenshot(join(shots, 'dreaming.png'));
  await button('Undo'); await seen('Undone.'); assert.equal(await memoryNamed(drafted.text), undefined, 'the line the dream added is gone');
  await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await browser.screenshot(join(shots, 'dreaming-dark.png'));
  await tab('Graph'); await until(() => evaluate("document.querySelectorAll('[data-memory-node]').length>30"), 'the graph again');
  await new Promise(done => setTimeout(done, 500)); // the camera's glide
  await browser.screenshot(join(shots, 'graph-dark.png'));
  await press('Escape');
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 430, height: 932, deviceScaleFactor: 1, mobile: true });
  await until(() => evaluate("document.querySelector('[aria-label=\"Show filters\"]')?.getBoundingClientRect().width>0&&document.querySelector('[role=combobox][aria-label=\"Filter by source\"]').getBoundingClientRect().width===0"), 'filters are folded on a phone');
  await browser.click('Show filters'); await until(() => evaluate("document.querySelector('[role=combobox][aria-label=\"Filter by source\"]').getBoundingClientRect().width>0"), 'and open on request'); await browser.click('Hide filters');
  for (const view of ['Graph', 'List', 'Dreaming']) { await tab(view); await new Promise(done => setTimeout(done, 500)); await browser.screenshot(join(shots, `phone-${view.toLowerCase()}.png`)); assert.ok(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'), `${view} fits a phone`); }

  // What the person types in a channel, in the app itself, reaches one member's dream.
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
  await browser.navigate(`${bridge.origin}/channels/platform`);
  await until(() => evaluate("Boolean([...document.querySelectorAll('main textarea, textarea')].find(item=>item.getBoundingClientRect().width>200))"), 'the channel composer', 15000);
  await evaluate("[...document.querySelectorAll('textarea')].find(item=>item.getBoundingClientRect().width>200).focus()");
  await browser.send('Input.insertText', { text: 'Rollbacks are announced in the platform channel first.' });
  await press('Enter');
  const waiting = async () => (await api('/api/memory/dreams')).members.filter(item => item.waiting);
  await until(async () => (await waiting()).length > 0, 'the channel message waits for a dream', 30000);
  assert.deepEqual((await waiting()).map(item => item.waiting), [1], 'and for one member only');
  await browser.navigate(`${bridge.origin}/memory?view=dreams`); await seen('Tidy now'); await browser.screenshot(join(shots, 'waiting.png'));

  // The squad switch.
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
  await browser.navigate(`${bridge.origin}/settings/memory`);
  await until(() => evaluate("document.querySelector('[role=switch][aria-label=\"Members share what they learn together\"]')?.getAttribute('aria-checked')==='true'"), 'sharing work is on by default', 15000);
  await evaluate("document.querySelector('[role=switch][aria-label=\"Members share what they learn together\"]').click()"); await browser.click('Save collection settings');
  await until(async () => (await api('/api/memory/settings')).shareWork === false, 'and can be switched off');
  assert.equal((await memoryNamed('Every guide opens with the command.')).workReaders?.length || 0, 0, 'what members learnt there is private again');
  assert.equal((await memoryNamed('Deploys need two reviewers.')).workReaders?.length, 3, 'what the person shared with a channel stays shared');
  assert.deepEqual(browser.errors, []);
  console.log('Shared work browser checks passed.');
} catch (failure) {
  if (browser) { await browser.screenshot(join(shots, 'failure.png')).catch(() => {}); console.error((await evaluate('document.body.innerText').catch(() => '')).slice(0, 3000)); }
  console.error(bridge.logs.slice(-1500)); throw failure;
} finally { await browser?.close(); await bridge.close(); }
