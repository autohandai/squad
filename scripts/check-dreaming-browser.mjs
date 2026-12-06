#!/usr/bin/env node
// Dreaming in the app (ADR-0293), against a real isolated bridge and a real
// browser: the member's Dreaming page explains the behaviour, holds the one
// setting (squad default or its own), and lists each run as a diff: green
// lines added, red lines taken out, a rejected count that opens to reasons,
// a failed run in the destructive colour, and the notes by topic. Settings ›
// Memory holds the squad-wide default. Screenshots land in
// .codex-artifacts/dreaming/.
import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { startDreamBridge } from './lib/dream-browser-fixture.mjs';
import { startBrowser, until } from './lib/reliability-browser.mjs';
import { seedOwnedBrowserFixture } from './lib/owned-bridge-fixture.mjs';

const shots = join(process.cwd(), '.codex-artifacts/dreaming');
await mkdir(shots, { recursive: true });
const bridge = await startDreamBridge();
let browser;
// This member's engine is a fake that answers only --version, --help and
// auth, and logs and fails anything else. The member has no project or
// workspace (the observer takes a workspace as a project), and the project
// observer, on by default and due 30 s after start, is turned off before any
// member exists. The fixture guard limits child execution and network access.
const fake = join(bridge.directory, 'fake-claude'), callsFile = join(bridge.directory, 'fake-calls.log');
const engineCalls = async () => (await readFile(callsFile, 'utf8').catch(() => '')).split('\n').filter(Boolean);
async function assertNoEngine(when) {
  const observer = await bridge.api('/api/project-observer');
  assert.equal(observer.data?.settings?.observeAssignedProjects, false, `the project observer is off ${when}`);
  assert.ok(Object.values(observer.data.observations || []).every(item => !item.lastAttemptAt), `the observer attempted no review ${when}`);
  assert.deepEqual(await engineCalls(), [], `no engine was asked to work ${when}`);
}

/** The bridge's state folder: where channels.json lives. */
async function stateDir(root) {
  for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) {
    if (entry.isFile() && entry.name === 'channels.json') return entry.parentPath || entry.path;
  }
  return '';
}

try {
  const eva = { id: 'dream-eva', name: 'Eva', role: 'Research analyst', status: 'online', workspace: '', projects: [], harness: { id: 'claude', executablePath: fake }, permissions: {}, createdAt: '2026-01-01T00:00:00Z' };
  await writeFile(fake, `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('1.0.0 (fake)'); process.exit(0); }
if (args[0] === '--help') { console.log('fake'); process.exit(0); }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, authMethod: 'fake' })); process.exit(0); }
require('node:fs').appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify(args).slice(0, 300) + '\\n');
process.exit(1);
`);
  await chmod(fake, 0o700);
  const off = await bridge.api('/api/project-observer', 'PUT', { settings: { observeAssignedProjects: false } });
  assert.ok(off.success, off.error);
  await assertNoEngine('at the start');
  browser = await startBrowser();
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false });
  await seedOwnedBrowserFixture(bridge, browser, { members: [eva], storage: { 'autohandSquad.v1.improvement': JSON.stringify({ observeAssignedProjects: false }) } });
  const state = await until(() => stateDir(bridge.directory), 'the bridge state folder', 30000);

  const at = minutes => new Date(Date.now() - minutes * 60_000).toISOString();
  const record = {
    version: 1, settings: null, checkpoint: at(20),
    failures: { count: 3, at: at(10), lastAt: at(12), engine: 'claude|', reason: 'Claude is overloaded.' },
    notes: { Release: [{ text: 'The release checklist has nine steps, starting with the changelog.', at: at(20) }], Storage: [{ text: 'Exports go to the archive bucket now', at: at(20) }] },
    runs: [
      { id: 'dream_3', at: at(20), trigger: 'idle', engine: 'claude', status: 'tidied', messages: 3,
        added: [{ text: 'I prefer answers with the command first.' }, { text: 'Release: see the note “Release”.' }],
        removed: [{ text: 'Exports go to the staging bucket.', reason: 'out of date' }, { text: 'The release checklist has nine steps, starting with the changelog.', reason: 'moved to Release' }],
        changed: [{ from: 'I am in Wellington on 2 November 2026.', to: 'I was in Wellington on 2 November 2026.' }],
        noted: [{ topic: 'Storage', text: 'Exports go to the archive bucket now' }],
        rejected: [{ kind: 'add', text: 'Igor loves long answers.', reason: "not the person's own words" }, { kind: 'add', text: 'Error: build failed at step 4', reason: "not the person's own words" }] },
      { id: 'dream_2', at: at(90), trigger: 'turn', engine: 'claude', status: 'failed', messages: 2, added: [], removed: [], changed: [], noted: [], rejected: [], error: 'Claude is overloaded.' },
      { id: 'dream_1', at: at(300), trigger: 'full', engine: 'claude', status: 'nothing', messages: 1, added: [], removed: [], changed: [], noted: [], rejected: [{ kind: 'add', text: 'thanks', reason: 'nothing to remember' }] },
    ],
  };
  const file = join(state, 'memory', 'dreams', `${eva.id}.json`);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(record), { mode: 0o600 });

  const api = async (path, method, body) => { const result = await bridge.api(path, method, body); assert.ok(result.success, `${method || 'GET'} ${path}: ${result.error}`); return result.data; };
  const served = await api(`/api/memory/dreams/${eva.id}`);
  assert.equal(served.runs.length, 3, 'the bridge serves the record');
  assert.deepEqual(served.settings, { mode: 'idle', idleMinutes: 15 }, 'no setting of its own: the squad default, idle for 15 minutes');

  const text = () => browser.evaluate('document.body.innerText');
  await browser.navigate(`${bridge.origin}/squad-members/${eva.id}/dreaming`);
  await until(async () => (await text()).includes('Tidying between chats') && (await browser.evaluate("document.querySelectorAll('[data-testid=dream-run]').length")) === 3, 'the Dreaming page with three runs', 30000);
  assert.ok(await browser.evaluate("[...document.querySelectorAll('aside a, aside button, nav a, nav button')].some(item => item.innerText.trim() === 'Dreaming')"), 'Dreaming in the member sidebar');
  const page = await text();
  for (const expected of ['Adds and takes out', 'Only your words', 'Kept apart', 'A record', 'To change a memory, tell Eva.', 'After 15 quiet minutes', 'Tidied', 'Could not tidy', 'Claude is overloaded.', 'Nothing to change', '2 not saved by Squad’s checks', 'Squad default (when idle for 15 minutes)', 'Notes', 'Release', 'Storage']) {
    assert.ok(page.includes(expected), `the page says “${expected}”`);
  }
  assert.equal(await browser.evaluate("document.querySelector('[data-testid=dreaming-last-failure]')?.innerText"), 'Last tidy failed: Claude is overloaded. Eva will try again when you send it a message or change its engine.', 'the page says why it stopped and what restarts it');
  const lines = await browser.evaluate("[...document.querySelectorAll('[data-testid=dream-run] p.rounded-sm')].map(p => ({ text: p.innerText, green: p.className.includes('emerald'), red: p.className.includes('rose') }))");
  assert.ok(lines.some(line => line.green && line.text.includes('I prefer answers with the command first.')), 'an added memory is a green line');
  assert.ok(lines.some(line => line.red && line.text.includes('Exports go to the staging bucket.')), 'a removed memory is a red line');
  assert.ok(lines.some(line => line.red && line.text.includes('I am in Wellington')) && lines.some(line => line.green && line.text.includes('I was in Wellington')), 'a past-tense change is red then green');
  assert.equal(await browser.evaluate("[...document.querySelectorAll('[data-testid=dream-run] textarea, [data-testid=dream-run] input')].length"), 0, 'the record is read-only');
  await browser.screenshot(join(shots, 'dreaming-light.png'));

  await browser.click('2 not saved by Squad’s checks');
  await until(async () => (await text()).includes("Igor loves long answers. · not the person's own words"), 'rejections open to their reasons');
  await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await browser.screenshot(join(shots, 'dreaming-dark-rejected.png'));
  await browser.send('Emulation.setEmulatedMedia', { features: [] });

  // A member's own setting, then back to the squad default.
  await api(`/api/memory/dreams/${eva.id}/settings`, 'PATCH', { settings: { mode: 'turn' } });
  assert.equal((await api(`/api/memory/dreams/${eva.id}`)).settings.mode, 'turn');
  await browser.navigate(`${bridge.origin}/squad-members/${eva.id}/dreaming`);
  await until(async () => (await browser.evaluate("document.querySelector('[aria-label=\"When to dream\"]')?.innerText || ''")).includes('After every turn'), 'the page shows the member’s own setting', 30000);
  await api(`/api/memory/dreams/${eva.id}/settings`, 'PATCH', { settings: null });
  assert.equal((await api(`/api/memory/dreams/${eva.id}`)).own, null, 'null follows the squad default again');

  // The squad-wide default lives with the memory settings.
  await api('/api/memory/settings', 'PATCH', { dreaming: { mode: 'idle', idleMinutes: 30 } });
  assert.deepEqual((await api(`/api/memory/dreams/${eva.id}`)).settings, { mode: 'idle', idleMinutes: 30 });
  await browser.navigate(`${bridge.origin}/settings/memory`);
  await until(async () => (await text()).includes('Between chats each member tidies its own memory'), 'Settings › Memory has the Dreaming default', 30000);
  assert.equal(await browser.evaluate("document.querySelector('[aria-label=\"Quiet minutes before dreaming\"]')?.value"), '30');
  await browser.evaluate("document.querySelector('section[aria-label=Dreaming]').scrollIntoView({ block: 'center' })");
  await browser.screenshot(join(shots, 'settings-memory-dreaming.png'));
  await assertNoEngine('at the end');
  console.log(`dreaming browser: passed; screenshots in ${shots}`);
} catch (error) {
  console.error(bridge.logs.slice(-3000));
  throw error;
} finally {
  await browser?.close();
  await bridge.close();
}
