// A new member asks for what it lacks (ADR-0365): the questions come from its
// saved state, each is asked once, and what it says it found is what is there.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { accessChange, appForRole, saveAnswers, savedAnswers, setUpOnlyToAnswer, setupAnswers, setupAsks, setupQuestions, wantsSetUp } from '../src/lib/member-setup.js';
import { builtInPoliciesForRank, capabilityModesForRank, toolsHeldBack } from '../src/lib/permission-policy.js';
import { startBridge, startBrowser, until } from './lib/reliability-browser.mjs';
import { seedOwnedBrowserFixture } from './lib/owned-bridge-fixture.mjs';

const ids = ['shell.read', 'shell.dev', 'file.read', 'search.text', 'patch.apply', 'workspace.outside', 'mcp.connectors'];
const low = (rank, permissionMode = 'restricted') => ({ permissionMode, builtInPolicies: builtInPoliciesForRank(rank), modes: capabilityModesForRank(ids, rank) });
const priya = { id: 'priya', name: 'Priya', role: 'Outbound Sales Lead', permissions: low(1), launch: { policy: 'restricted' }, workspace: '/w/site' };
for (const rank of [1, 2]) for (const mode of ['restricted', 'interactive', 'unrestricted']) assert.ok(setUpOnlyToAnswer(low(rank, mode)) > 20, `rank ${rank}, ${mode}`);
assert.equal(setUpOnlyToAnswer(low(4)), 0, 'a working member is not asked'); assert.equal(setUpOnlyToAnswer({}), 0); assert.equal(setUpOnlyToAnswer(undefined), 0);
assert.deepEqual(setupQuestions(priya, { gap: 'connect', needsFolder: true }), ['access', 'folder', 'app']);
assert.deepEqual(setupQuestions(priya, { gap: 'connect', fresh: false }), ['access'], 'a member you know does not pitch an app');
assert.deepEqual(setupQuestions(priya, { answers: { access: 'answer' }, gap: 'connect' }), [], 'told only to answer: nothing more is asked');
for (const gap of [null, '', 'fix']) assert.deepEqual(setupQuestions({ ...priya, permissions: low(4) }, { gap }), [], `gap ${gap}`);
const working = accessChange(priya, 'interactive'); assert.equal(working.launch.policy, 'ask'); assert.equal(toolsHeldBack(working.permissions), 0); assert.equal(working.permissions.builtInPolicies.read_file, 'allow');
assert.equal(accessChange(priya, 'unrestricted').launch.policy, 'yes');
assert.deepEqual(['Outbound Prospecting', 'Chief of Staff', 'Principal AI Engineer', 'Product Designer', 'Researcher', 'Lead Technical Writer & Editor'].map((role) => appForRole({ role })?.id || ''), ['gmail', 'google-calendar', 'github', 'figma', '', '']);
assert.match(setupAsks('access', priya), new RegExp(`${setUpOnlyToAnswer(priya.permissions)} of my tools`)); assert.match(setupAsks('app', priya), /read and draft your email.*Gmail/);
assert.ok(!setupAnswers(priya, { access: 'interactive' })[0][2].includes('had a look'), 'nothing is claimed about a folder nobody read');
assert.match(setupAnswers(priya, { access: 'interactive' }, { folder: { path: '/w/site', name: 'site', summary: 'A React web app' } })[0][2], /I had a look at site: a React web app\./);
const box = new Map(), storage = { getItem: (key) => box.get(key) ?? null, setItem: (key, value) => box.set(key, value) };
assert.equal(wantsSetUp(priya, [{ role: 'agent' }], storage), true); assert.equal(wantsSetUp(priya, [{ role: 'user' }], storage), false);
saveAnswers(storage, 'priya', { access: 'answer' }); assert.equal(wantsSetUp(priya, [], storage), false); assert.deepEqual(savedAnswers(storage, 'noor'), {});

const shots = '.codex-artifacts/member-setup';
const bridge = await startBridge({ prepare: async (directory) => {
  const entry = join(directory, 'setup-sdk.mjs');
  await writeFile(entry, "export class AutohandSDK{async start(){}async *streamPrompt(){yield{type:'message_end',content:'On it.'};yield{type:'agent_end'};}async interrupt(){}async close(){}}");
  return { AUTOHAND_AGENT_SDK_ENTRY: entry, AUTOHAND_AGENT_SDK_DIR: directory };
} });
let browser;
try {
  const { mkdir } = await import('node:fs/promises'), site = join(bridge.directory, 'site'); await mkdir(site);
  await writeFile(join(site, 'package.json'), JSON.stringify({ dependencies: { react: '1' } })); await writeFile(join(site, 'index.html'), '');
  const member = (id, name, role, permissions = low(1)) => ({ id, name, role, status: 'online', harness: { id: 'autohand' }, workspace: site, projects: [{ path: site }], launch: { policy: 'restricted' }, permissions });
  browser = await startBrowser();
  await seedOwnedBrowserFixture(bridge, browser, { members: [member('priya', 'Priya', 'Outbound Sales Lead'), member('noor', 'Noor', 'Writer'), member('sana', 'Sana', 'Writer'), member('ida', 'Ida', 'Writer', low(4, 'interactive')), { ...member('rui', 'Rui', 'Writer'), workspace: '', projects: [] }],
    messages: { sana: [{ id: 'u1', role: 'user', body: 'Hello', status: 'complete', startedAt: new Date(Date.now() - 9000).toISOString() }, { id: 'a1', role: 'agent', body: 'Hi.', status: 'complete', startedAt: new Date(Date.now() - 8000).toISOString() }] } });
  const has = (code, label) => until(() => browser.evaluate(`!!(${code})`), label, process.env.CI ? 30000 : 12000);
  const open = async (id) => { await browser.navigate(`${bridge.origin}/conversations/new?member=${id}`); await has(`document.querySelector('.chat-writing-surface textarea')`, `${id}'s chat`); };
  const setup = `document.querySelector('[data-testid=member-setup]')`, asks = (question) => has(`${setup}?.dataset.question === '${question}'`, `asks: ${question}`);
  const press = (label) => browser.evaluate(`[...${setup}.querySelectorAll('button')].find((node) => node.textContent.trim() === ${JSON.stringify(label)}).click()`);
  const saved = async (id) => (await bridge.api('/api/channels')).data.agentChannelAccess[id].agent;

  await open('priya'); await asks('access');
  assert.equal(await browser.evaluate(`document.querySelectorAll('[data-testid=tools-held-back]').length`), 0, 'asked once, not twice on one screen');
  await browser.screenshot(`${shots}/asks.png`);
  await press('Work, but ask me first'); await asks('app');
  await until(async () => (await saved('priya')).permissions.builtInPolicies.read_file === 'allow', 'the tools are on');
  assert.equal((await saved('priya')).permissions.permissionMode, 'interactive');
  await has(`${setup}.innerText.includes('I had a look at site')`, 'it says what it found'); assert.match(await browser.evaluate(`${setup}.innerText`), /React/);
  assert.equal(await browser.evaluate(`document.activeElement?.textContent.trim()`), 'Connect Gmail', 'the keyboard goes on from the next answer');
  await browser.screenshot(`${shots}/app.png`);
  await press('Not now'); await asks('start'); await browser.screenshot(`${shots}/start.png`);
  await browser.evaluate(`${setup}.querySelector('.divide-y button').click()`);
  await has(`document.querySelector('.chat-writing-surface textarea').value.length > 20`, 'a first task is ready to send');
  await browser.evaluate(`document.querySelector('.chat-writing-surface').closest('form').requestSubmit()`);
  await has(`document.body.innerText.includes('On it.') && !${setup}`, 'the work starts and the setup is over');

  await open('noor'); await asks('access'); await press('Just answer questions'); await asks('start');
  assert.equal((await saved('noor')).permissions.builtInPolicies.read_file, 'block', 'nothing was turned on');
  await open('noor'); await has(`document.body.innerText.toLowerCase().includes('try asking')`, 'the usual welcome'); assert.equal(await browser.evaluate(`!!${setup}`), false, 'not asked again');
  assert.equal(await browser.evaluate(`document.querySelectorAll('[data-testid=tools-held-back]').length`), 0);

  await open('rui'); await asks('access'); await press('Act on your own'); await asks('folder'); await browser.screenshot(`${shots}/folder.png`);
  assert.equal(await browser.evaluate(`document.querySelectorAll('[data-testid=default-workspace-consent]').length`), 1, 'one folder prompt');
  await press('Create folder'); await asks('start'); assert.match((await saved('rui')).workspace, /Documents[\\/]autohand-desktop$/); assert.equal((await saved('rui')).permissions.permissionMode, 'unrestricted');

  await open('sana'); const held = `document.querySelector('[data-testid=tools-held-back]')`; await has(held, 'a member already talked to says it too');
  await browser.evaluate(`[...${held}.querySelectorAll('button')].find((node) => node.textContent === 'Turn on').click()`);
  await until(async () => (await saved('sana')).permissions.builtInPolicies.read_file === 'allow', 'on, from Play it safe'); assert.equal((await saved('sana')).permissions.permissionMode, 'interactive');
  await has(`!${held}`, 'the line is gone');
  await open('ida'); await has(`document.body.innerText.toLowerCase().includes('try asking')`, 'a working member opens as before'); assert.equal(await browser.evaluate(`!!${setup}`), false);
  assert.deepEqual(browser.errors, []);
  console.log('PASS member setup: a new member asks for its tools, says what it found, offers its app and a first task; an answer is kept, and a working member asks nothing.');
} catch (error) { console.error('at', await browser?.evaluate("location.href+' '+document.readyState+' '+performance.now()+' '+document.querySelector('header')?.innerText").catch((e) => e.message), browser?.errors); await browser?.screenshot(`${shots}/failure.png`).catch(() => {}); throw error; } finally { await browser?.close(); await bridge.close(); }
