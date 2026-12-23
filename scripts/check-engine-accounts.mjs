#!/usr/bin/env node
// More than one sign-in per engine (ADR-0348), through the real bridge and
// ownership broker. The CLIs are stand-ins that keep a sign-in in their
// account folder, as the real ones do, and record what they were started with.
//   node scripts/check-engine-accounts.mjs [--browser]
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { seedOwnedBrowserFixture } from './lib/owned-bridge-fixture.mjs';
import { startBridge, startBrowser, until } from './lib/reliability-browser.mjs';

const bridge = await startBridge({ prepare: async directory => {
  const bin = join(directory, 'bin'), log = join(directory, 'calls.jsonl');
  await mkdir(bin, { recursive: true });
  const shared = (engine, home) => `#!${process.execPath}
    const fs=require('node:fs'),path=require('node:path');const args=process.argv.slice(2),home=process.env.${home},file=path.join(home,'signed-in');
    const names=${engine === 'claude' ? "['ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','CLAUDE_CODE_OAUTH_TOKEN']" : "['OPENAI_API_KEY','CODEX_API_KEY','CODEX_ACCESS_TOKEN']"};
    fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({engine:'${engine}',home,args,keys:names.filter(name=>name in process.env)})+'\\n');
    const who=fs.existsSync(file)?fs.readFileSync(file,'utf8'):'';`;
  await writeFile(join(bin, 'codex'), `${shared('codex', 'CODEX_HOME')}
    if(args[0]==='--version')console.log('codex 0.179.0');
    else if(args[0]==='login'&&args[1]==='status'){if(who)console.log('Logged in using ChatGPT');else{console.error('Not logged in');process.exitCode=1;}}
    else if(args[0]==='login'){console.log('Open https://example.test/codex');fs.writeFileSync(file,'codex');fs.writeFileSync(path.join(home,'auth.json'),'{}');}
    else if(args[0]==='logout')fs.rmSync(file,{force:true});
    else if(args.includes('exec')){
      if(fs.existsSync(path.join(home,'limit'))){console.log(JSON.stringify({type:'error',message:'You have reached your usage limit.'}));process.exitCode=1;}
      else{const thread='thread-'+path.basename(home);console.log(JSON.stringify({type:'thread.started',thread_id:thread}));console.log(JSON.stringify({type:'item.completed',item:{id:'a',type:'agent_message',text:'Answered from '+path.basename(home)}}));console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:1,output_tokens:1}}));}
    }`);
  // 1.x: the pinned SDK path needs the real protocol; the argument path is the same account code.
  await writeFile(join(bin, 'claude'), `${shared('claude', 'CLAUDE_CONFIG_DIR')}
    if(args[0]==='--version')console.log('1.5.0 (Claude Code)');
    else if(args[0]==='--help')console.log('--model <model>  Model');
    else if(args[0]==='auth'&&args[1]==='status'){fs.writeFileSync(path.join(home,'.claude.json'),'{}');console.log(JSON.stringify({loggedIn:Boolean(who),authMethod:who?'claude.ai':'none',email:who}));}
    else if(args[0]==='auth'&&args[1]==='login'){console.log('Open https://example.test/claude');fs.writeFileSync(file,path.basename(home)+'@example.test');}
    else if(args[0]==='auth'&&args[1]==='logout')fs.rmSync(file,{force:true});
    else{console.log(JSON.stringify({type:'system',subtype:'init',session_id:'s-'+path.basename(home),model:'opus'}));console.log(JSON.stringify({type:'assistant',message:{content:[{type:'text',text:'Answered from '+path.basename(home)}]}}));console.log(JSON.stringify({type:'result',subtype:'success',session_id:'s-'+path.basename(home),result:'Answered from '+path.basename(home)}));}`);
  for (const name of ['codex', 'claude']) {
    await chmod(join(bin, name), 0o755);
    await mkdir(join(directory, `own-${name}`), { recursive: true });
    await writeFile(join(directory, `own-${name}`, 'signed-in'), `own-${name}@example.test`);
  }
  await writeFile(join(directory, 'own-codex', 'auth.json'), '{}');
  return { PATH: bin, CODEX_HOME: join(directory, 'own-codex'), CLAUDE_CONFIG_DIR: join(directory, 'own-claude'), ANTHROPIC_API_KEY: 'fixture-key', OPENAI_API_KEY: 'fixture-key' };
} });
let browser;
try {
  const { api } = bridge, project = bridge.project;
  const calls = async () => (await readFile(join(bridge.directory, 'calls.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  // Only member turns (`-p`): Squad also starts Claude without a message to read
  // the default account's usage and models, whenever a page asks for them.
  const runs = async engine => (await calls()).filter(call => call.engine === engine && call.args.includes(engine === 'codex' ? 'exec' : '-p'));
  const good = result => { assert.equal(result.success, true, `${JSON.stringify(result)}\n${bridge.logs.slice(-1500)}`); return result.data; };
  const signIn = async (engine, id) => {
    good(await api(`/api/engine-accounts/${engine}/${id}/sign-in`, 'POST', {}));
    return until(async () => { const flow = good(await api(`/api/engine-accounts/${engine}/${id}/sign-in`)); return flow.state === 'done' && flow; }, `${engine} sign-in`, 20000);
  };
  const member = async (id, harness, modelRouting) => {
    const agent = { id, name: 'Eva', role: 'Engineer', workspace: project, projects: [{ path: project }], harness, permissions: {}, modelRouting: modelRouting || { fallbacks: [] } };
    const saved = good(await api(`/api/members/${id}/channel-access`, 'PUT', { agent, profile: '', profilePatch: { harness, modelRouting: agent.modelRouting } }));
    assert.equal(saved.profile.harness.account || '', harness.account || '', 'the chosen account is saved'); return agent;
  };
  const chat = (agent, prompt = 'Hello') => api('/api/chat', 'POST', { agentId: agent.id, agent, workspace: project, prompt }, 30000);

  // Names are checked; an account starts signed out whatever keys the bridge has.
  assert.equal((await api('/api/engine-accounts', 'POST', { engine: 'autohand', name: 'Work' })).status, 400);
  assert.equal((await api('/api/engine-accounts', 'POST', { engine: 'claude', name: '  ' })).status, 400);
  const work = {}, folder = {};
  for (const engine of ['claude', 'codex']) {
    work[engine] = good(await api('/api/engine-accounts', 'POST', { engine, name: 'Work' })).id;
    const context = (await api('/api/ownership/context')).data; assert.ok(context);
  }
  assert.equal((await api('/api/engine-accounts', 'POST', { engine: 'claude', name: 'work' })).status, 409, 'one name per engine');
  const row = async (engine, refresh = '') => good(await api(`/api/harnesses${refresh}`)).harnesses.find(item => item.id === engine);
  for (const engine of ['claude', 'codex']) {
    const listed = await row(engine);
    assert.equal(listed.status, 'ready'); assert.deepEqual(listed.accounts.map(item => [item.accountName, item.status]), [['Work', 'setup-required']], 'an API key on this computer does not sign an account in');
    const agent = await member(`signed-out-${engine}`, { id: engine, account: work[engine] });
    const refused = await chat(agent); assert.equal(refused.success, false); assert.match(refused.error, /not signed in/, 'a signed-out account never uses the default sign-in');
  }
  assert.equal((await runs('claude')).length + (await runs('codex')).length, 0);

  // The vendor's own sign-in runs in the account's folder, for both engines and for the default.
  for (const engine of ['claude', 'codex']) {
    assert.equal((await signIn(engine, work[engine])).readiness.status, 'ready');
    folder[engine] = (await calls()).findLast(call => call.engine === engine && call.home.endsWith(work[engine])).home;
    assert.notEqual(folder[engine], join(bridge.directory, `own-${engine}`));
    if (process.platform !== 'win32') assert.equal((await stat(folder[engine])).mode & 0o777, 0o700, 'only this user can read it');
    assert.equal((await row(engine)).accounts[0].status, 'ready');
    assert.equal((await signIn(engine, 'default')).readiness.status, 'ready', 'the engine\'s own sign-in button works through the broker');
    assert.equal(JSON.stringify(await api('/api/engine-accounts')).includes(folder[engine]), false, 'folders stay on the bridge');
  }
  assert.equal((await row('claude')).accounts[0].account.email, `${work.claude}@example.test`);

  // A turn runs in the account's folder with no other credential; the default is unchanged.
  for (const engine of ['claude', 'codex']) {
    const agent = await member(`eva-${engine}`, { id: engine, account: work[engine] }), plain = await member(`ben-${engine}`, { id: engine });
    assert.match(good(await chat(agent)).reply, new RegExp(work[engine]));
    const used = (await runs(engine)).at(-1); assert.equal(used.home, folder[engine]); assert.deepEqual(used.keys, [], 'no API key outranks the account');
    assert.match(good(await chat(plain)).reply, new RegExp(`own-${engine}`));
    assert.ok((await runs(engine)).at(-1).keys.length, 'the default sign-in sees what it always saw');
    // Moving between accounts neither resumes the other's conversation nor loses its own.
    good(await chat(agent, 'Again')); assert.ok((await runs(engine)).at(-1).args.some(arg => arg.endsWith(work[engine])), 'resumes its own conversation');
    good(await chat(await member(agent.id, { id: engine }), 'Switch')); const moved = (await runs(engine)).at(-1);
    assert.equal(moved.home, join(bridge.directory, `own-${engine}`)); assert.equal(moved.args.some(arg => arg.endsWith(work[engine]) && !arg.includes('/')), false, 'never resumes another account\'s conversation');
  }

  // A second account of the same engine is a fallback of its own.
  await writeFile(join(bridge.directory, 'own-codex', 'limit'), '');
  const eva = await member('eva-fallback', { id: 'codex' }, { fallbacks: [{ harness: { id: 'codex', account: work.codex } }] });
  const answered = good(await chat(eva)); assert.match(answered.reply, new RegExp(work.codex));
  assert.equal(answered.routing.fallback, true); assert.equal(answered.routing.used.account, 'Work');
  const saved = good(await api(`/api/members/${eva.id}/model-routing`)); assert.ok(Object.values(saved.health).some(entry => entry.reason === 'quota'));

  if (process.argv.includes('--browser')) await browse();

  // Renaming keeps the sign-in. Removing signs out, deletes the folder and never falls back to the default.
  assert.equal(good(await api(`/api/engine-accounts/claude/${work.claude}`, 'PATCH', { name: 'Client' })).name, 'Client');
  assert.deepEqual((await row('claude')).accounts.map(item => [item.accountName, item.status]), [['Client', 'ready']]);
  await bridge.restart(); assert.equal((await row('claude')).accounts[0].status, 'ready', 'accounts survive a restart');
  // A turn just before, so the bridge still remembers this account as ready.
  const last = await member('eva-claude', { id: 'claude', account: work.claude }); assert.match(good(await chat(last)).reply, new RegExp(work.claude));
  good(await api(`/api/engine-accounts/claude/${work.claude}`, 'DELETE'));
  assert.ok((await calls()).some(call => call.home === folder.claude && call.args.join(' ') === 'auth logout')); assert.equal(existsSync(folder.claude), false);
  assert.equal(existsSync(join(bridge.directory, 'own-claude', 'signed-in')), true, 'the default sign-in is untouched');
  const before = (await runs('claude')).length, gone = await chat(last);
  assert.equal(gone.success, false); assert.match(gone.error, /no longer on this computer/); assert.equal((await runs('claude')).length, before, 'the default account is not billed instead');
  console.log(`PASS engine accounts: separate sign-in, folder, credentials, conversations and fallback per account; removal never falls back to the default sign-in${browser ? '; Settings and Runs with in a browser' : ''}.`);

  async function browse() {
    const person = await member('ada-codex', { id: 'codex' });
    browser = await startBrowser();
    await seedOwnedBrowserFixture(bridge, browser);
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    const see = (expression, label) => until(() => browser.evaluate(`(() => { ${expression} })()`), label, 20000);
    const row = key => `const row = document.querySelector('[data-account-row="${key}"]');`;
    const type = (label, text) => browser.evaluate(`(() => { const input = document.querySelector('input[aria-label="${label}"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(text)}); input.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const pick = async (trigger, option) => {
      await see(`const item = document.querySelector('${trigger}'); if (!item || item.disabled) return false; item.focus(); return document.activeElement === item;`, `${trigger} can be used`);
      await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }); await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await see(`const item = [...document.querySelectorAll('[role="option"]')].find(node => node.textContent.trim().startsWith(${JSON.stringify(option)})); if (!item) return false; item.focus(); return document.activeElement === item;`, `the ${option} choice`);
      await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }); await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await see(`return !document.querySelector('[role="option"]');`, 'the list closes');
    };
    const shot = async name => { const folder = join(process.cwd(), '.codex-artifacts', 'engine-accounts'); await mkdir(folder, { recursive: true }); await writeFile(join(folder, `${name}.png`), Buffer.from((await browser.send('Page.captureScreenshot', { format: 'png' })).data, 'base64')); };

    await browser.navigate(`${bridge.origin}/settings/agent-accounts`);
    await see(`${row('codex:default')} return row?.textContent.includes('Signed in');`, 'the default account');
    assert.equal(await browser.evaluate(`Boolean(document.querySelector('[data-account-row="codex:default"] [aria-label$="options"]'))`), false, 'the default account can\'t be renamed or removed');
    await see(`${row(`codex:${work.codex}`)} return row?.textContent.includes('Work');`, 'the extra account');
    await type('New Codex account name', 'Client'); await browser.evaluate(`document.querySelector('input[aria-label="New Codex account name"]').form.requestSubmit()`);
    await see(`return [...document.querySelectorAll('[data-account-row^="codex:"]')].some(item => item.textContent.includes('Client') && item.textContent.includes('Signed in'));`, 'a new account is added and signed in');
    await shot('settings');

    // Runs with: the account sits under the engine and is saved with the member.
    await browser.navigate(`${bridge.origin}/squad-members/${person.id}/model`);
    await pick('[aria-label="Codex account"]', 'Work');
    await see(`return document.body.innerText.includes('Codex (Work)');`, 'the page names the account'); await shot('runs-with');
    await browser.click('Save');
    const saved = async () => { const rows = Object.values(JSON.parse(await readFile(join(bridge.dataRoot, 'channels.json'), 'utf8')).agentChannelAccess || {}); return rows.map(item => item.agent).find(item => item?.id === person.id); };
    await until(async () => (await saved())?.harness.account === work.codex, 'the member keeps the account', 20000);
    // Another account of the same engine can stand in for it.
    await see(`const add = document.querySelector('[aria-label="Add fallback"]'); if (!add || add.disabled) return false; add.click(); return true;`, 'Add fallback');
    await pick('[aria-label="Fallback engine 1"]', 'Codex (Client)'); await shot('fallback'); await browser.click('Done');
    await until(async () => (await saved()).modelRouting?.fallbacks?.[0]?.harness?.account, 'the fallback keeps its account', 20000);
    // Choosing another engine leaves the account behind.
    await pick('#model-page-harness', 'Claude Code'); await browser.click('Save');
    await until(async () => { const { harness } = await saved(); return harness.id === 'claude' && !harness.account; }, 'a new engine starts on its default account', 20000);
    assert.deepEqual(browser.errors || [], []);
  }
} finally { await browser?.close(); await bridge.close(); }
