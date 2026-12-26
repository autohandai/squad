// Folders a person names, a member can't reach, or gives by hand (ADR-0362).
// The first case is a report from the owner: a mistyped folder, and a member
// that answered it couldn't get there. Controlled engine, real bridge.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closestFolder, typos } from '../server/closest-folder.mjs';
import { refusedPaths } from '../src/lib/folder-access.js';
import { startBridge, startBrowser, until } from './lib/reliability-browser.mjs';
import { seedOwnedBrowserFixture } from './lib/owned-bridge-fixture.mjs';

const said = "I can't reach that folder from this session — it's scoped to `/w/squad-test`, and the shell and file tools are blocked here.\nTwo ways forward: run the wrangler command yourself from `~/Developer/dark-web-cli` or start a session with that folder added.";
assert.deepEqual(refusedPaths(said, 'in the folder ~/Developer/dar-web-cli/ you can connect'), ['/w/squad-test', '~/Developer/dark-web-cli', '~/Developer/dar-web-cli/']);
assert.deepEqual(refusedPaths('Done. The draft is in ~/Developer/site.', 'use ~/Developer/site'), []);
assert.equal(typos('dar-web-cli', 'dark-web-cli'), 1); assert.equal(typos('ab', 'ba'), 1);
const scratch = await mkdtemp(join(tmpdir(), 'squad-folders-'));
try {
  for (const name of ['code/dark-web-cli/api', 'code/site-one', 'code/site-two', 'code/abc']) await mkdir(join(scratch, name), { recursive: true });
  assert.equal(await closestFolder(join(scratch, 'code/dar-web-cli'), scratch), join(scratch, 'code/dark-web-cli'));
  assert.equal(await closestFolder(join(scratch, 'code/dar-web-cli/api'), scratch), join(scratch, 'code/dark-web-cli/api'));
  for (const none of ['code/site-xne', 'code/abd', 'code/entirely-new', 'code/dar-web-cli/nothing', 'code/site-one', '../elsewhere']) if (none !== 'code/site-xne') assert.equal(await closestFolder(join(scratch, none), scratch), '', none);
  assert.equal(await closestFolder(join(scratch, 'code/site-ooo'), scratch), '', 'two as close: no guess');
} finally { await rm(scratch, { recursive: true, force: true }); }

const shots = '.codex-artifacts/folder-access';
const bridge = await startBridge({ prepare: async (directory) => {
  const entry = join(directory, 'folder-sdk.mjs'), home = directory; // A check's bridge runs with its own folder as HOME (ADR-0302).
  for (const name of ['squad-test', 'Documents', 'Developer/dark-web-cli', 'Developer/notes']) await mkdir(join(home, name), { recursive: true });
  await writeFile(entry, [
    "import{appendFileSync}from'node:fs';",
    'export class AutohandSDK{constructor(options){this.options=options;}async start(){}',
    `async *streamPrompt(input){const text=typeof input==='string'?input:input?.message||JSON.stringify(input);appendFileSync(${JSON.stringify(join(directory, 'prompts.jsonl'))},JSON.stringify(text)+'\\n');`,
    "const content=text.includes('You now have access')?'Read the notes.':text.includes('read my notes')?\"I can't reach that folder; it's outside my workspace. They look to be in `~/Developer/notes`.\":'Draft saved.';yield{type:'message_end',content};yield{type:'agent_end'};}",
    'async interrupt(){}async close(){}}',
  ].join('\n'));
  return { AUTOHAND_AGENT_SDK_ENTRY: entry, AUTOHAND_AGENT_SDK_DIR: directory };
} });
let browser;
try {
  const home = await realpath(bridge.directory), workspace = join(home, 'squad-test');
  const mara = { id: 'mara', name: 'Mara', role: 'Writer', status: 'online', workspace, projects: [{ path: workspace }], harness: { id: 'autohand' }, permissions: { permissionMode: 'unrestricted' } };
  browser = await startBrowser(); await seedOwnedBrowserFixture(bridge, browser, { members: [mara] });
  await browser.navigate(`${bridge.origin}/mara`);
  const has = (code, label) => until(() => browser.evaluate(`!!(${code})`), label, 30000);
  const say = async (text) => { await has(`document.querySelector('.chat-writing-surface textarea')`, 'the composer'); await browser.fill('.chat-writing-surface textarea', text); await browser.evaluate(`document.querySelector('.chat-writing-surface').closest('form').requestSubmit()`); };
  const saved = async () => (await bridge.api('/api/channels')).data.agentChannelAccess.mara.agent.projects.map((project) => project.path);
  const trigger = `document.querySelector('button[aria-label^="Workspace for Mara"]')`, popover = `document.querySelector('[data-slot="popover-content"][aria-label="Working folder"]')`;
  const picker = async (open) => { if (await browser.evaluate(`!!${popover}`) !== open) await browser.evaluate(`${trigger}.click()`); await has(open ? popover : `!${popover}`, open ? 'the folders' : 'the folders closed'); };
  const listed = (path) => `[...${popover}.querySelectorAll('[cmdk-item]')].some((item) => item.innerText.includes(${JSON.stringify(path)}))`;
  const dark = join(home, 'Developer/dark-web-cli');

  await say('in the folder ~/Developer/dar-web-cli/ put the article in draft'); await has(`document.body.innerText.includes('Draft saved.')`, 'the reply');
  assert.deepEqual(await saved(), [workspace, dark], 'the folder that is there was given');
  const told = await readFile(join(bridge.directory, 'prompts.jsonl'), 'utf8'); assert.ok(told.includes('most likely means') && told.includes(dark), 'the member knows which folder is meant');
  await picker(true); await has(listed(dark), 'it is in the list without reloading'); await browser.screenshot(`${shots}/list.png`);
  await browser.evaluate(`${popover}.querySelector('button[aria-label^="Remove dark-web-cli"], button[aria-label*="dark-web-cli"]').click()`);
  await until(async () => (await saved()).length === 1, 'removed from the member'); await has(`!${listed(dark)}`, 'and from the list'); assert.equal(await browser.evaluate(`!!${popover}.querySelector('button[aria-label^="Remove"]')`), false, 'the last folder stays');
  await browser.evaluate(`[...${popover}.querySelectorAll('button')].find((node) => node.textContent.includes('Give access to Documents')).click()`);
  await until(async () => (await saved()).includes(join(home, 'Documents')), 'Documents given'); assert.match(await browser.evaluate(`${trigger}.getAttribute('title')`), /squad-test$/, 'where Mara works did not move');
  await has(`!${popover}.querySelector('[role=status]')`, 'saved'); await picker(false);

  await say('Please read my notes');
  await has(`document.querySelector('[data-testid=folder-access]')?.innerText.includes('Developer/notes')`, 'the folder the reply could not reach is offered'); await browser.screenshot(`${shots}/offer.png`);
  await browser.click('Allow and continue'); await has(`document.body.innerText.includes('Read the notes.')`, 'Mara went on');
  assert.ok((await saved()).includes(join(home, 'Developer/notes')));
  assert.deepEqual(browser.errors, []);
  console.log('PASS folder access: a mistyped folder is found, given and listed; folders can be removed and given by name; one a reply could not reach is offered and the member goes on.');
} catch (error) { await browser?.screenshot(`${shots}/failure.png`).catch(() => {}); throw error; } finally { await browser?.close(); await bridge.close(); }
