// Model Security in the window (ADR-0299): turned on with the real Permissions
// switch, it holds the header's engine menu, the composer's settings, the
// Harness page and the Model page; "Hide the model picker in chat" hides the
// pickers in chat with one sentence in their place; turning it off gives
// everything back. Isolated fixture bridge, fixture engines, no model calls.
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startBridge, startBrowser, until } from './lib/reliability-browser.mjs';
import { prepareModelRoutingFixture } from './lib/model-routing-fixtures.mjs';
import { seedOwnedBrowserFixture } from './lib/owned-bridge-fixture.mjs';

const artifact = process.env.MODEL_SECURITY_ARTIFACTS || '.codex-artifacts/model-security';
await mkdir(artifact, { recursive: true });
const bridge = await startBridge({ prepare: prepareModelRoutingFixture, cwd: process.env.MODEL_SECURITY_CWD || process.cwd() });
let browser, failed = 0, passed = 0;
const check = async (name, run) => {
  try { await run(); passed += 1; console.log(`ok   ${name}`); }
  catch (error) { failed += 1; console.log(`FAIL ${name}\n     ${String(error.message).split('\n').slice(0, 5).join('\n     ')}`); await browser.screenshot(`${artifact}/failed-${failed}.png`).catch(() => {}); }
};
try {
  const folder = process.cwd();
  const member = { id: 'asq_security_window', name: 'Eva', role: 'Reviewer', workspace: folder, projects: [{ path: folder }], harness: { id: 'autohand' }, modelAssignment: { mode: 'inherit' }, modelRouting: { version: 1, fallbacks: [{ harness: { id: 'codex', model: 'codex-recovery' } }] }, permissions: {} };
  const second = join(bridge.workspaceRoot, 'second');
  await mkdir(second, { recursive: true });
  const other = { ...member, id: 'asq_security_codex', name: 'Cody', harness: { id: 'codex' }, modelRouting: { version: 1, fallbacks: [] } };
  browser = await startBrowser();
  await seedOwnedBrowserFixture(bridge, browser, { members: [member, other] });
  const saved = async (id = member.id) => (await bridge.api('/api/channels')).data.agentChannelAccess[id].agent;
  const has = selector => browser.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
  const text = selector => browser.evaluate(`document.querySelector(${JSON.stringify(selector)})?.innerText||''`);
  const chat = async (id = member.id, name = 'Eva') => {
    await browser.navigate(`${bridge.origin}/conversations/new?member=${id}`);
    await until(() => browser.evaluate(`Boolean(document.querySelector('textarea[placeholder="Talk to ${name}..."]')&&document.querySelector('[data-testid=chat-engine-label]'))`), 'chat', 60000);
  };
  const menu = async () => { await chat(); await browser.evaluate("document.querySelector('[data-testid=chat-engine-label]').click()"); await until(() => has('[data-testid=primary-engine]'), 'engine menu'); };
  const composer = async () => { await chat(); await browser.evaluate("[...document.querySelectorAll('form button[aria-label]')].find(b=>b.querySelector('svg.lucide-sliders-horizontal')).click()"); await until(() => has('[data-slot=popover-content]'), 'composer settings'); };
  const page = async (section, ready) => { await browser.navigate(`${bridge.origin}/squad-members/${member.id}/${section}`); await until(() => browser.evaluate(`document.body.innerText.includes(${JSON.stringify(ready)})`), `${section} page`, 60000); };
  const panel = async (id = member.id) => {
    await browser.navigate(`${bridge.origin}/squad-members/${id}/permissions`);
    await until(() => browser.evaluate("[...document.querySelectorAll('[role=tab]')].some(t=>t.textContent==='Model Security')"), 'permissions page', 60000);
    await until(async () => { if (await browser.evaluate("document.body.innerText.includes('for runs that must not change model')")) return true; const [x, y] = JSON.parse(await browser.evaluate("JSON.stringify((()=>{const t=[...document.querySelectorAll('[role=tab]')].find(t=>t.textContent==='Model Security');t.scrollIntoView({block:'center'});const r=t.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2];})())"));
    for (const type of ['mousePressed', 'mouseReleased']) await browser.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }); await new Promise(done => setTimeout(done, 400)); }, 'model security panel', 20000);
  };
  const flip = label => browser.evaluate(`[...document.querySelectorAll('label')].find(l=>l.innerText.startsWith(${JSON.stringify(label)})).querySelector('[role=switch]').click()`);
  const rule = async () => { const agent = await saved(); return Object.values(agent.permissions.workspaceOverrides || {})[0] || agent.permissions; };

  await panel();
  await flip('Model security');
  await until(async () => (await rule()).modelSecurityEnabled === true, 'the switch saves');
  await check('the Permissions page says what is held', async () => {
    await until(() => has('[data-testid=model-security-on]'), 'sentence', 4000);
    assert.match(await text('[data-testid=model-security-on]'), /engine, model, thinking level and fallbacks can't be changed/);
  });
  await check('header menu: held values, no pickers, fallbacks readable', async () => {
    await menu();
    assert.match(await text('[data-testid=primary-engine]'), /Model Security holds Eva to Autohand AI, auto\./);
    assert.equal(await browser.evaluate("document.querySelectorAll('[data-slot=popover-content] [role=combobox]').length"), 0, 'a picker is left in the menu');
    assert.ok(await has('[data-testid=primary-engine] [data-testid=model-security-held]'), 'the held values');
    assert.match(await text('[data-testid=held-fallbacks]'), /Codex · codex-recovery[\s\S]*not used while Model Security is on/);
    await browser.screenshot(`${artifact}/menu-held.png`);
  });
  await check('a held message that fails says why and where to change it, in the chat', async () => {
    await writeFile(join(bridge.directory, 'fail-autohand'), 'fail');
    try {
      await chat();
      await browser.fill('textarea[placeholder="Talk to Eva..."]', 'Answer me.');
      await until(() => browser.evaluate("[...document.querySelectorAll('button')].some(b=>b.getAttribute('aria-label')==='Send chat message'&&!b.disabled)"), 'message ready');
      await browser.click('Send chat message');
      await until(() => browser.evaluate("document.querySelector('main').innerText.includes('so no other engine or model answered. Change it or turn it off in Permissions › Model Security.')"), 'the reason in the chat', 30000);
      await until(() => browser.evaluate("!document.querySelector('button[aria-label=\"Stop chat response\"]')"), 'the turn has ended', 10000);
      const turns = (await readFile(join(bridge.directory, 'model-calls.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse).filter(row => row.engine !== 'autohand' && row.kind === 'turn');
      assert.deepEqual(turns, [], 'another engine answered');
      await browser.screenshot(`${artifact}/held-failure.png`);
    } finally { await rm(join(bridge.directory, 'fail-autohand')); }
  });
  await check('composer: no model picker while held', async () => {
    await composer();
    await new Promise(done => setTimeout(done, 800));
    assert.equal(await browser.evaluate("document.querySelectorAll('[data-slot=popover-content] [role=combobox]').length"), 1, 'a picker other than Policy is left in the composer');
    assert.match(await text('[data-testid=composer-model-security]'), /Model Security holds Eva/);
  });
  await check('Harness page: nothing to save, and the way to Permissions', async () => {
    await page('harness', 'Runs with');
    assert.equal(await has('#profile-harness'), false, 'the Harness page still offers an engine');
    assert.match(await text('[data-testid=model-security-note]'), /Model Security holds Eva[\s\S]*Open Permissions/);
  });
  await check('Model page: no assignment to save', async () => {
    await page('model', 'Effective model');
    assert.equal(await browser.evaluate("document.body.innerText.includes('Save model assignment')"), false, 'the Model page still offers an assignment');
    assert.match(await text('[data-testid=model-security-note]'), /Model Security holds Eva/);
  });
  await panel();
  await flip('Hide the model picker in chat');
  await until(async () => (await rule()).modelSecurity?.lockModelSelector === true, 'the hide switch saves');
  await check('Hide the model picker in chat: the header menu shows one sentence only', async () => {
    await menu();
    assert.match(await text('[data-testid=primary-engine]'), /^Model Security holds Eva to Autohand AI, auto\. Change it or turn it off in Permissions › Model Security\.\s+Open Permissions$/);
    assert.equal(await has('[data-slot=popover-content] [data-testid=model-security-held]'), false);
    assert.equal(await has('[data-slot=popover-content] section[aria-label=Fallbacks]'), false);
    await browser.screenshot(`${artifact}/menu-hidden.png`);
  });
  await check('Hide the model picker in chat: the composer shows one sentence only', async () => {
    await composer();
    assert.equal(await has('[data-slot=popover-content] [data-testid=model-security-held]'), false);
    assert.equal(await text('[data-testid=composer-model-security]'), 'Model Security holds Eva to Autohand AI, auto. Change it or turn it off in Permissions › Model Security.');
    await browser.screenshot(`${artifact}/composer-hidden.png`);
  });
  await check('a member on another engine is told it has no effect', async () => {
    await panel(other.id);
    assert.equal(await text('[data-testid=model-security-external]'), 'Cody runs with Codex. Model Security holds members that run with Autohand Code, so it has no effect until Cody does.');
  });
  await check('where the folder is changed, the window says what it does to the hold', async () => {
    const agent = await saved();
    const overrides = agent.permissions.workspaceOverrides;
    const [held] = Object.keys(overrides);
    const permissions = { ...agent.permissions, workspaceOverrides: { ...overrides, [second]: { ...overrides[held], modelSecurityEnabled: false } } };
    const projects = [{ path: folder }, { path: second }];
    const put = await bridge.api(`/api/members/${member.id}/channel-access`, 'PUT', { agent: { ...agent, permissions, projects }, profilePatch: { permissions, projects }, changed: ['permissions', 'projects'] });
    assert.equal(put.success, true, put.error);
    await browser.navigate(`${bridge.origin}/squad-members/${member.id}/project`);
    await until(() => browser.evaluate("document.querySelectorAll('[data-testid=model-security-folder]').length===2"), 'both folders say what they do', 30000);
    const lines = JSON.parse(await browser.evaluate("JSON.stringify([...document.querySelectorAll('[data-testid=model-security-folder]')].map(e=>e.innerText))"));
    assert.ok(lines.includes('Model Security holds Eva here. Removing this folder ends it.'), lines.join(' | '));
    assert.ok(lines.some(line => /^Model Security holds Eva in .+, not in second\. Here the chosen engine, model and fallbacks apply\.$/.test(line)), lines.join(' | '));
    await browser.screenshot(`${artifact}/folders.png`);
    const moved = await bridge.api(`/api/members/${member.id}/channel-access`, 'PUT', { agent: { ...(await saved()), workspace: second }, profilePatch: { workspace: second }, changed: ['workspace'] });
    assert.equal(moved.success, true, moved.error);
    await chat();
    await until(async () => /holds Eva in .+, not in second\./.test(await text('[data-testid=composer-hold-elsewhere]')), 'the sentence beside the folder in the composer', 20000);
    await browser.screenshot(`${artifact}/composer-folder.png`);
    const back = await bridge.api(`/api/members/${member.id}/channel-access`, 'PUT', { agent: { ...(await saved()), workspace: folder }, profilePatch: { workspace: folder }, changed: ['workspace'] });
    assert.equal(back.success, true, back.error);
  });
  await check('turning it off gives the pickers and the saves back', async () => {
    await panel();
    await flip('Model security');
    await until(async () => (await rule()).modelSecurityEnabled === false, 'the switch saves');
    await menu();
    await until(() => has('[data-testid=primary-engine] #chat-harness'), 'the engine picker');
    const agent = await saved();
    assert.equal(agent.modelAssignment?.mode, 'inherit', 'the member’s own model choice was replaced by the held one');
    assert.equal(agent.modelRouting.fallbacks[0].harness.model, 'codex-recovery');
  });
  console.log(`${failed ? 'FAIL' : 'PASS'} Model Security window: ${passed} passed, ${failed} failed.`);
} catch (error) { await browser?.screenshot(`${artifact}/failure.png`).catch(() => {}); console.error(bridge.logs.slice(-1500)); throw error; }
finally { await browser?.close(); await bridge.close(); }
if (failed) process.exit(1);
