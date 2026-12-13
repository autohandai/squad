// A member on another computer is saved there (ADR-0025), and a window that
// has not seen that computer's newest choice must not overwrite it (ADR-0299).
// Two real isolated bridges: `host` runs the member, `gateway` is the computer
// whose window edits it. An older Squad is the host behind a proxy that lacks
// what an older Squad lacks. With --browser the real header menu is driven.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir } from 'node:fs/promises';
import { startBridge, startBrowser, until } from './lib/reliability-browser.mjs';
import { prepareModelRoutingFixture } from './lib/model-routing-fixtures.mjs';
import { seedOwnedBrowserFixture } from './lib/owned-bridge-fixture.mjs';

const cwd = process.env.MODEL_SECURITY_CWD || process.cwd();
const hostCwd = process.env.REMOTE_HOST_CWD || cwd; // a really older Squad, to see the notice
const STALE = 'Member profile changed. Read it again before applying this edit.';
const folder = process.cwd();
const host = await startBridge({ prepare: prepareModelRoutingFixture, cwd: hostCwd });
let gateway, browser, older, failed = 0, passed = 0;
const check = async (name, run) => {
  try { await run(); passed += 1; console.log(`ok   ${name}`); }
  catch (error) { failed += 1; console.log(`FAIL ${name}\n     ${String(error.message).split('\n').slice(0, 6).join('\n     ')}`); await browser?.screenshot(`${artifact}/failed-${failed}.png`).catch(() => {}); }
};
const artifact = process.env.REMOTE_SAVES_ARTIFACTS || '.codex-artifacts/remote-member-saves';
const member = id => ({ id, name: 'Kai', role: 'Reviewer', workspace: folder, projects: [{ path: folder }], harness: { id: 'autohand' }, modelAssignment: { mode: 'inherit' }, modelRouting: { version: 1, fallbacks: [] }, permissions: {} });
const onHost = async id => (await host.api('/api/channels')).data.agentChannelAccess[id]?.agent;
const path = id => `/api/members/${id}/channel-access`;

try {
  gateway = await startBridge({ prepare: prepareModelRoutingFixture, cwd });
  const token = (await host.api('/api/remote/tokens', 'POST', { label: 'Gateway' })).data.token;
  const runOn = async (id, url = host.origin, label = 'Mac mini') => {
    const saved = await gateway.api(`/api/remote/members/${id}`, 'PUT', { url, token, label });
    assert.equal(saved.success, true, saved.error);
  };
  const oldSquad = async () => {
    if (older) return older.origin;
    // What an older Squad answers: no way to read the saved revision, and a
    // save that says nothing about a check.
    const server = createServer(async (req, res) => {
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      if (/channel-access$/.test(req.url) && req.method === 'GET') { res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ success: false, error: 'Not found' })); return; }
      let body = Buffer.concat(chunks);
      if (/channel-access$/.test(req.url) && body.length) { const { changed: _c, ...rest } = JSON.parse(body); if (rest.expectedProfileRevision === null) delete rest.expectedProfileRevision; body = Buffer.from(JSON.stringify(rest)); }
      const headers = { ...req.headers }; delete headers.host; delete headers['content-length']; delete headers.connection; delete headers['transfer-encoding'];
      const answer = await fetch(host.origin + req.url, { method: req.method, headers, ...(body.length ? { body } : {}) });
      let text = await answer.text();
      if (/channel-access$/.test(req.url)) { const parsed = JSON.parse(text); if (parsed.data) delete parsed.data.revisionChecked; text = JSON.stringify(parsed); }
      res.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') || 'application/json' }); res.end(text);
    });
    await new Promise(done => server.listen(0, '127.0.0.1', done));
    older = { server, origin: `http://127.0.0.1:${server.address().port}` };
    return older.origin;
  };

  if (!process.argv.includes('--browser')) {
    await check('the window reads the other computer’s profile and revision', async () => {
      await runOn('kai-read');
      const before = await gateway.api(path('kai-read'));
      assert.equal(before.data?.saved, false, JSON.stringify(before).slice(0, 200));
      assert.equal(before.data.profileRevision, null);
      assert.equal((await gateway.api(path('kai-read'), 'PUT', { agent: member('kai-read'), profile: '' })).success, true);
      await host.api(path('kai-read'), 'PUT', { agent: member('kai-read'), profilePatch: { harness: { id: 'codex' } } });
      const after = await gateway.api(path('kai-read'));
      assert.equal(after.data.profileRevision, 1);
      assert.equal(after.data.profile.harness.id, 'codex');
    });
    await check('a stale save is refused, in the same words as a local one', async () => {
      await runOn('kai-stale');
      await gateway.api(path('kai-stale'), 'PUT', { agent: member('kai-stale'), profile: '' });
      const newer = await host.api(path('kai-stale'), 'PUT', { agent: member('kai-stale'), profilePatch: { harness: { id: 'claude' } }, expectedProfileRevision: 0 });
      assert.equal(newer.success, true, newer.error);
      const stale = await gateway.api(path('kai-stale'), 'PUT', { agent: member('kai-stale'), profilePatch: { harness: { id: 'codex' } }, expectedProfileRevision: 0 });
      assert.equal(stale.success, false);
      assert.equal(stale.status, 409);
      assert.equal(stale.error, STALE);
      assert.equal((await onHost('kai-stale')).harness.id, 'claude');
      const retry = await gateway.api(path('kai-stale'), 'PUT', { agent: member('kai-stale'), profilePatch: { harness: { id: 'codex' } }, expectedProfileRevision: 1 });
      assert.equal(retry.success, true, retry.error);
      assert.equal(retry.data.revisionChecked, true, 'the save says it was checked');
      assert.equal(retry.data.profileRevision, 2);
    });
    await check('a first save is refused when another window saved first', async () => {
      await runOn('kai-first');
      const first = await gateway.api(path('kai-first'), 'PUT', { agent: member('kai-first'), profilePatch: { harness: { id: 'codex' } }, expectedProfileRevision: null });
      assert.equal(first.success, true, first.error);
      const second = await gateway.api(path('kai-first'), 'PUT', { agent: member('kai-first'), profilePatch: { harness: { id: 'claude' } }, expectedProfileRevision: null });
      assert.equal(second.error, STALE);
      assert.equal((await onHost('kai-first')).harness.id, 'codex');
    });
    await check('Model Security is refused there too, in its own words', async () => {
      await runOn('kai-held');
      await gateway.api(path('kai-held'), 'PUT', { agent: { ...member('kai-held'), permissions: { modelSecurityEnabled: true, modelSecurity: { provider: 'autohandai', model: 'fixture-moa' } } }, profile: '' });
      const answer = await gateway.api(path('kai-held'), 'PUT', { agent: member('kai-held'), profilePatch: { harness: { id: 'codex' } }, changed: ['harness'] });
      assert.equal(answer.success, false, 'the engine was changed');
      assert.equal(answer.error, 'Model Security holds Kai to Autohand AI, fixture-moa. Change it or turn it off in Permissions › Model Security.');
    });
    await check('an older Squad there: the save is kept, and nothing claims a check', async () => {
      await runOn('kai-older', await oldSquad(), 'Old Mac');
      assert.equal((await gateway.api(path('kai-older'))).success, false, 'it can’t be read');
      const answer = await gateway.api(path('kai-older'), 'PUT', { agent: member('kai-older'), profilePatch: { harness: { id: 'codex' } }, changed: ['harness'] });
      assert.equal(answer.success, true, answer.error);
      assert.equal(answer.data.revisionChecked, undefined);
      assert.equal((await onHost('kai-older')).harness.id, 'codex', 'the save reached it');
    });
  } else {
    await mkdir(artifact, { recursive: true });
    const url = process.env.REMOTE_HOST_CWD ? host.origin : await oldSquad();
    for (const id of ['asq_kai_now', 'asq_kai_old']) assert.equal((await host.api(path(id), 'PUT', { agent: member(id), profile: '' })).success, true);
    // This computer's own copy of both was saved many edits ago or later: its
    // revision count says nothing about the other computer's.
    browser = await startBrowser();
    await seedOwnedBrowserFixture(gateway, browser, { members: [member('asq_kai_now'), { ...member('asq_kai_old'), name: 'Olga' }] });
    await runOn('asq_kai_now'); await runOn('asq_kai_old', url, 'Old Mac');
    const key = async (name, code, vk) => { for (const type of ['keyDown', 'keyUp']) await browser.send('Input.dispatchKeyEvent', { type, key: name, code, windowsVirtualKeyCode: vk }); };
    const open = async (id, name) => {
      await browser.navigate(`${gateway.origin}/conversations/new?member=${id}`);
      await until(() => browser.evaluate(`Boolean(document.querySelector('textarea[placeholder="Talk to ${name}..."]')&&document.querySelector('[data-testid=chat-engine-label]'))`), 'chat', 60000);
      await browser.evaluate("document.querySelector('[data-testid=chat-engine-label]').click()");
      await until(() => browser.evaluate("Boolean(document.querySelector('[data-testid=primary-engine] #chat-harness'))"), 'engine menu');
    };
    const pick = async text => {
      await browser.evaluate("document.querySelector('#chat-harness').focus()");
      await key('Enter', 'Enter', 13);
      await until(() => browser.evaluate(`[...document.querySelectorAll('[role=option]')].some(o=>o.textContent.startsWith(${JSON.stringify(text)}))`), `option ${text}`);
      await browser.evaluate(`(()=>{const o=[...document.querySelectorAll('[role=option]')].find(o=>o.textContent.startsWith(${JSON.stringify(text)}));o.focus();})()`);
      await key('Enter', 'Enter', 13);
    };
    const menu = () => browser.evaluate("document.querySelector('[data-testid=primary-engine]').innerText");
    const revision = async () => (await onHost('asq_kai_now')).profileRevision;
    const elsewhere = async patch => { const answer = await host.api(path('asq_kai_now'), 'PUT', { agent: await onHost('asq_kai_now'), profilePatch: patch, expectedProfileRevision: await revision() }); assert.equal(answer.success, true, answer.error); };

    await elsewhere({ harness: { id: 'claude' } });
    await check('window: opens with what the other computer has saved', async () => {
      await open('asq_kai_now', 'Kai');
      await until(async () => (await menu()).includes('Claude Code'), 'the other computer’s engine is shown');
    });
    await check('window: a stale choice is refused beside the control, and Retry decides against the newer profile', async () => {
      await open('asq_kai_now', 'Kai');
      await until(async () => (await menu()).includes('Claude Code'), 'this window is up to date');
      await elsewhere({ harness: { id: 'autohand', model: 'fixture-fantail' }, description: 'Changed on the Mac mini' });
      await pick('Codex');
      await until(async () => (await menu()).includes(STALE) || (await onHost('asq_kai_now')).harness.id === 'codex', 'an answer to the stale save', 15000);
      assert.equal((await onHost('asq_kai_now')).harness.id, 'autohand', 'the newer choice was overwritten');
      assert.ok((await menu()).includes(STALE), await menu());
      const buttons = await browser.evaluate("JSON.stringify([...document.querySelectorAll('[data-testid=primary-engine] [role=alert] button')].map(b=>b.innerText.trim()))");
      assert.deepEqual(JSON.parse(buttons), ['Retry', 'Discard']);
      await browser.screenshot(`${artifact}/stale-refused.png`);
      await browser.evaluate("[...document.querySelectorAll('[data-testid=primary-engine] [role=alert] button')].find(b=>b.innerText.trim()==='Retry').click()");
      await until(async () => (await onHost('asq_kai_now')).harness.id === 'codex', 'Retry saves');
      assert.equal((await onHost('asq_kai_now')).description, 'Changed on the Mac mini', 'the other edit survives');
    });
    await check('window: Discard shows the other computer’s choice', async () => {
      await open('asq_kai_now', 'Kai');
      await until(async () => (await menu()).includes('Codex'), 'Codex shown');
      await elsewhere({ harness: { id: 'claude' } });
      await pick('Autohand Code');
      await until(async () => (await menu()).includes(STALE), 'refused');
      await browser.evaluate("[...document.querySelectorAll('[data-testid=primary-engine] [role=alert] button')].find(b=>b.innerText.trim()==='Discard').click()");
      await until(async () => (await menu()).includes('Claude Code') && !(await menu()).includes(STALE), 'the newer choice is shown');
    });
    await check('window: a choice made before the other computer answered is refused too', async () => {
      await elsewhere({ harness: { id: 'codex' } });
      const { identifier } = await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: `(()=>{const original=window.fetch.bind(window);let held=0;window.fetch=async(input,options)=>{const path=new URL(typeof input==='string'?input:input.url,location.origin).pathname;if(path.endsWith('/asq_kai_now/channel-access')&&(options?.method||'GET')==='GET'&&!held++)return new Promise(()=>{});return original(input,options);};})()` });
      try {
        await open('asq_kai_now', 'Kai');
        assert.ok(!(await menu()).includes('Codex'), 'the window does not know of Codex yet');
        await pick('Claude Code');
        await until(async () => (await menu()).includes(STALE) || (await onHost('asq_kai_now')).harness.id === 'claude', 'an answer', 15000);
        assert.equal((await onHost('asq_kai_now')).harness.id, 'codex', 'a choice this window never saw was overwritten');
      } finally { await browser.send('Page.removeScriptToEvaluateOnNewDocument', { identifier }); }
    });
    await check('window: an unrelated page save never carries an old copy over newer fields', async () => {
      await open('asq_kai_now', 'Kai');
      await elsewhere({ description: 'Newest description' });
      // Fallbacks in the menu save without the check, like the profile pages.
      await until(() => browser.evaluate("(()=>{const b=[...document.querySelectorAll('section[aria-label=Fallbacks] button')].find(b=>b.innerText.trim()==='Add'&&!b.disabled);b?.click();return Boolean(b);})()"), 'Add is ready');
      await until(async () => (await onHost('asq_kai_now')).modelRouting.fallbacks.length === 1, 'fallback saved there');
      assert.equal((await onHost('asq_kai_now')).description, 'Newest description');
    });
    await check('window: an older Squad there keeps the save and the menu says it may be unchecked', async () => {
      await open('asq_kai_old', 'Olga');
      await pick('Codex');
      await until(async () => (await onHost('asq_kai_old')).harness.id === 'codex', 'saved there');
      await until(async () => (await menu()).includes('Saved on Old Mac. Squad there is older and may not check for newer changes, so update it.'), 'the notice');
      await browser.screenshot(`${artifact}/older-squad.png`);
    });
    if (!failed) assert.deepEqual(browser.errors, []);
  }
  console.log(`${failed ? 'FAIL' : 'PASS'} remote member saves: ${passed} passed, ${failed} failed.`);
} catch (error) { console.error(gateway?.logs.slice(-2000)); throw error; }
finally { older?.server.close(); await browser?.close(); await gateway?.close(); await host.close(); }
if (failed) process.exit(1);
