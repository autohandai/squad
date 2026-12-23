#!/usr/bin/env node
// Reply threads working in their own copy of the project (ADR-0346), through
// the real bridge. The engines are stand-ins that write files where they are
// started; git, and Zit when installed, are real.
//   node scripts/check-thread-copies.mjs [--browser] [--worktree]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { seedOwnedBrowserFixture } from './lib/owned-bridge-fixture.mjs';
import { startBridge, startBrowser, until } from './lib/reliability-browser.mjs';

// Not the bridge's own lookup: a check outside the guard loads no engine code (ADR-0302).
const findZit = () => process.platform === 'win32' ? '' : process.env.ZIT_BIN || String(process.env.PATH).split(delimiter).map(folder => join(folder, 'zit')).find(existsSync) || '';
const zit = process.argv.includes('--worktree') ? '' : findZit();
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Person', '-c', 'user.email=person@example.test', ...args], { cwd, encoding: 'utf8' }).trimEnd();
// `EDIT {"file":"text"} END` in the newest message says what to write.
const editor = `const edits=text=>{const found=[...text.matchAll(/EDIT (\\{.*?\\}) END/g)].at(-1);return found?JSON.parse(found[1]):{};};`;
const bridge = await startBridge({ prepare: async directory => {
  const bin = join(directory, 'bin'), calls = join(directory, 'calls.jsonl'), entry = join(directory, 'sdk.mjs');
  await mkdir(bin, { recursive: true });
  if (zit) { await copyFile(zit, join(bin, 'zit')); await chmod(join(bin, 'zit'), 0o755); }
  await writeFile(entry, `import {appendFileSync,writeFileSync,existsSync} from 'node:fs';import {join} from 'node:path';${editor}
    export class AutohandSDK{constructor(options){this.options=options;}async start(){}async interrupt(){}async close(){}
      async *streamPrompt({message}){
        appendFileSync(${JSON.stringify(calls)},JSON.stringify({engine:'autohand',cwd:this.options.cwd,addDir:this.options.addDir,args:this.options.extraArgs,system:this.options.appendSystemPrompt,message})+'\\n');
        yield {type:'message_start'};
        while(message.includes('WAIT')&&!existsSync(${JSON.stringify(join(directory, 'go'))})){await new Promise(done=>setTimeout(done,50));yield {type:'heartbeat'};}
        const work=edits(message);for(const [file,text] of Object.entries(work))writeFileSync(join(this.options.cwd,file),text);
        if(/BREAK EDIT(?![\\s\\S]*EDIT )/.test(message))writeFileSync(join(this.options.cwd,'.git'),'gitdir: /nowhere');
        yield {type:'message_end',content:'Edited '+Object.keys(work).map(file=>join(this.options.cwd,file)).join(', ')+'.'};
      }}`);
  await writeFile(join(bin, 'codex'), `#!${process.execPath}\nconst fs=require('node:fs');const args=process.argv.slice(2);${editor}
    if(args[0]==='--version'){console.log('codex 0.162.1');process.exit();}
    if(args[0]==='login'){console.log('Logged in using ChatGPT');process.exit();}
    if(args[0]==='app-server'){require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const p=JSON.parse(line);if(p.id!==undefined)console.log(JSON.stringify({id:p.id,result:p.method==='model/list'?{data:[{id:'codex-one',model:'codex-one',displayName:'Codex One',hidden:false,isDefault:true}],nextCursor:null}:{}}));});}
    else{fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify({engine:'codex',cwd:process.cwd(),args})+'\\n');
      for(const [file,text] of Object.entries(edits(args.at(-1))))fs.writeFileSync(file,text);
      console.log(JSON.stringify({type:'thread.started',thread_id:'t'}));console.log(JSON.stringify({type:'item.completed',item:{id:'a',type:'agent_message',text:'Codex done.'}}));console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:1,output_tokens:1}}));}`);
  await chmod(join(bin, 'codex'), 0o755);
  const codexHome = join(directory, 'codex'); await mkdir(codexHome, { recursive: true }); await writeFile(join(codexHome, 'auth.json'), '{"fixture":true}');
  return { AUTOHAND_AGENT_SDK_ENTRY: entry, AUTOHAND_AGENT_SDK_DIR: directory, PATH: bin, CODEX_HOME: codexHome };
} });
let browser;
try {
  const root = bridge.project, other = join(bridge.directory, 'other');
  await mkdir(join(root, 'docs'), { recursive: true }); await mkdir(other, { recursive: true });
  const lines = Array.from({ length: 20 }, (_, index) => `line ${index}`).join('\n') + '\n';
  await writeFile(join(root, 'a.txt'), lines); await writeFile(join(root, 'docs/guide.md'), '# Guide\n');
  git(root, 'init', '-q', '-b', 'main'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'first');
  await writeFile(join(root, 'a.txt'), lines + 'uncommitted\n');
  const calls = async () => (await readFile(join(bridge.directory, 'calls.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  const member = async (id, harness, folder = root) => {
    const agent = { id, name: 'Eva', role: 'Engineer', workspace: folder, projects: [{ path: folder }, ...(folder === root ? [{ path: join(root, 'docs') }] : []), { path: other }], harness, permissions: {} };
    await bridge.api(`/api/members/${id}/channel-access`, 'PUT', { agent, profile: '' }); return agent;
  };
  const eva = await member('copy-eva', { id: 'autohand' }), cora = await member('copy-cora', { id: 'codex' });
  const open = async (agent, id) => (await bridge.api(`/api/members/${agent.id}/threads`, 'POST', { root: { id, role: 'user', body: `Work on ${id}` } })).data;
  const at = (agent, thread, action = '') => `/api/members/${agent.id}/threads/${thread.id}${action && `/${action}`}`;
  const read = async (agent, thread) => (await bridge.api(at(agent, thread))).data;
  const start = (agent, thread, text, extra = {}) => bridge.api(at(agent, thread, 'messages'), 'POST', { text, workspace: agent.workspace, ...extra });
  const settled = (agent, thread) => until(async () => { const now = await read(agent, thread); return !now.working && !now.measuring && now; }, 'the thread settles', 20000);
  const turn = async (agent, thread, work, extra) => { const sent = await start(agent, thread, `EDIT ${JSON.stringify(work)} END`, extra); assert.equal(sent.success, true, JSON.stringify(sent)); return settled(agent, thread); };

  // Two threads of one member at once, each in its own copy.
  const one = await open(eva, 'one'), two = await open(eva, 'two');
  await start(eva, one, `WAIT EDIT ${JSON.stringify({ 'a.txt': lines.replace('line 2\n', 'line two\n') + 'uncommitted\n', 'one.txt': 'one\n' })} END`);
  await start(eva, two, `WAIT EDIT ${JSON.stringify({ 'a.txt': lines.replace('line 15\n', 'line fifteen\n') + 'uncommitted\n' })} END`);
  await until(async () => (await calls()).length === 2, 'both threads are running at once', 20000);
  assert.equal((await bridge.api(at(eva, one, 'accept'), 'POST', {})).status, 409, 'a working thread can\'t be accepted');
  await writeFile(join(bridge.directory, 'go'), 'go');
  const [first, second] = [await settled(eva, one), await settled(eva, two)];
  assert.equal(first.folder?.engine, zit ? 'zit' : 'worktree', bridge.logs); assert.notEqual(first.folder.path, second.folder.path);
  const [callOne, callTwo] = (await calls()); assert.notEqual(callOne.cwd, callTwo.cwd);
  assert.deepEqual([callOne.cwd, callTwo.cwd].sort(), [first.folder.path, second.folder.path].sort(), 'the engine runs in the copy');
  const mine = [callOne, callTwo].find(call => call.cwd === first.folder.path);
  assert.ok(mine.addDir.includes(join(first.folder.path, 'docs')) && mine.addDir.includes(other)); assert.equal(mine.addDir.some(path => path === root || path.startsWith(`${root}/`)), false, 'the project folder itself is not offered');
  assert.ok(mine.args.includes(first.folder.path)); assert.match(mine.system, new RegExp(`Selected workspace: ${first.folder.path}`)); assert.match(mine.message, /own copy of the project/);
  assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), lines + 'uncommitted\n', 'the folder waits for Accept');
  assert.equal(first.folder.changes.total, 2); assert.equal(first.messages.at(-1).body, `Edited ${join(root, 'a.txt')}, ${join(root, 'one.txt')}.`, 'the reply names the person\'s own paths');
  assert.equal(first.folder.base, undefined, 'commit ids stay on the bridge');
  const profile = JSON.parse(await readFile(join(bridge.appRoot, 'agents', eva.id, 'profile.json'), 'utf8')), config = await readFile(join(bridge.appRoot, 'agents', eva.id, 'config.json'), 'utf8');
  assert.equal(profile.workspace, root); assert.equal(JSON.stringify(profile).includes(first.folder.path), false, 'the member keeps its saved folder'); assert.equal(config.includes(first.folder.path), false);

  // Review, restart, refuse deletion, accept both.
  assert.match((await bridge.api(at(eva, one, 'changes'))).data.patch, /\+line two/);
  await bridge.restart();
  assert.equal((await read(eva, one)).folder.changes.total, 2, 'changes survive a restart');
  const refused = await bridge.api(at(eva, one), 'DELETE'); assert.equal(refused.status, 409); assert.match(refused.error, /haven't accepted/);
  const [acceptedOne, acceptedTwo] = await Promise.all([one, two].map(thread => bridge.api(at(eva, thread, 'accept'), 'POST', {})));
  assert.equal(acceptedOne.success, true, JSON.stringify(acceptedOne)); assert.equal(acceptedTwo.success, true, JSON.stringify(acceptedTwo));
  const both = await readFile(join(root, 'a.txt'), 'utf8'); assert.match(both, /line two[\s\S]*line fifteen[\s\S]*uncommitted/); assert.equal(await readFile(join(root, 'one.txt'), 'utf8'), 'one\n');
  assert.equal(git(root, 'log', '--oneline').split('\n').length, 1, 'nothing was committed'); assert.equal(git(root, 'diff', '--cached', '--name-only'), '');

  // A clash changes nothing, is remembered, and can be handed back.
  await turn(eva, one, { 'a.txt': both.replace('line 9\n', 'line nine (thread)\n') });
  await writeFile(join(root, 'a.txt'), both.replace('line 9\n', 'line nine (person)\n'));
  const clash = await bridge.api(at(eva, one, 'accept'), 'POST', {}); assert.equal(clash.status, 409); assert.deepEqual(clash.conflicts, ['a.txt']);
  assert.match(await readFile(join(root, 'a.txt'), 'utf8'), /nine \(person\)/); assert.deepEqual((await read(eva, one)).folder.clash, ['a.txt']);
  assert.deepEqual((await bridge.api(at(eva, one, 'update'), 'POST', {})).data.folder.conflicts, ['a.txt']);
  assert.equal((await turn(eva, one, { 'a.txt': both.replace('line 9\n', 'line nine (both)\n') })).folder.conflicts.length, 0);
  assert.equal((await bridge.api(at(eva, one, 'accept'), 'POST', {})).success, true); assert.match(await readFile(join(root, 'a.txt'), 'utf8'), /nine \(both\)/);

  // Discard, then delete. The copy goes and the folder stays.
  const unwanted = await turn(eva, two, { 'no.txt': 'no\n' }); assert.equal(unwanted.folder.changes.total, 1);
  assert.equal((await bridge.api(at(eva, two, 'discard'), 'POST', {})).data.folder, null); assert.equal(existsSync(unwanted.folder.path), false); assert.equal(existsSync(join(root, 'no.txt')), false);
  assert.equal((await bridge.api(at(eva, two), 'DELETE')).data.removed, true);

  // The moment a reply is finished its changes may not be read yet: never idle, never deletable.
  const quick = await open(eva, 'quick'); await start(eva, quick, 'EDIT {"quick.txt":"quick"} END');
  await until(async () => { const now = await read(eva, quick); if (now.working) return false; assert.ok(now.measuring || now.folder?.changes, 'a finished thread says it is still reading its changes'); assert.equal((await bridge.api(at(eva, quick), 'DELETE')).status, 409); return !now.measuring; }, 'the changes are read', 20000);
  // A copy that can't be read keeps its work and says so.
  const quickCopy = (await read(eva, quick)).folder.path, link = await readFile(join(quickCopy, '.git'), 'utf8');
  await start(eva, quick, 'BREAK EDIT {"quick.txt":"two"} END');
  const unread = await settled(eva, quick); assert.ok(unread.folder.unread); assert.equal((await bridge.api(at(eva, quick), 'DELETE')).status, 409); assert.equal(await readFile(join(quickCopy, 'quick.txt'), 'utf8'), 'two');
  await writeFile(join(quickCopy, '.git'), link); const again = await bridge.api(at(eva, quick, 'update'), 'POST', {}); assert.equal(again.success, true, JSON.stringify(again)); assert.equal(again.data.folder.unread, ''); assert.equal(again.data.folder.changes.total, 1);
  await bridge.api(at(eva, quick, 'discard'), 'POST', {});

  // A check's bridge leaves the repository it runs from alone.
  const own = await open(eva, 'own-repo'); assert.equal((await bridge.api(at(eva, own, 'messages'), 'POST', { text: 'Hello', requestId: 'own-repo', workspace: process.cwd() })).status, 202);
  assert.equal((await settled(eva, own)).shared, 'a check runs from it');

  // An outside engine; the setting off; a folder that isn't a Git project.
  const codex = await open(cora, 'codex'), byCodex = await turn(cora, codex, { 'codex.txt': 'codex\n' });
  const codexCall = (await calls()).findLast(call => call.engine === 'codex'); assert.ok(codexCall, JSON.stringify(byCodex.messages.at(-1))); assert.equal(codexCall.cwd, byCodex.folder.path); assert.equal(codexCall.args[codexCall.args.indexOf('-C') + 1], byCodex.folder.path); assert.equal(existsSync(join(root, 'codex.txt')), false);
  const shared = await open(eva, 'shared'), direct = await turn(eva, shared, { 'direct.txt': 'direct\n' }, { ownCopy: false }); assert.equal(direct.folder, null); assert.equal(await readFile(join(root, 'direct.txt'), 'utf8'), 'direct\n', 'with the setting off a thread edits the folder, as before');
  const plain = await member('copy-plain', { id: 'autohand' }, other), notes = await open(plain, 'notes'), inPlace = await turn(plain, notes, { 'note.txt': 'note\n' });
  assert.equal(inPlace.folder, null); assert.match(inPlace.shared, /not a Git project/); assert.equal(await readFile(join(other, 'note.txt'), 'utf8'), 'note\n');
  // The main conversation is untouched by all this.
  const main = await bridge.api('/api/chat', 'POST', { agentId: eva.id, agent: eva, workspace: root, prompt: 'EDIT {"main.txt":"main"} END' }, 20000); assert.equal(main.success, true, JSON.stringify(main)); assert.equal(await readFile(join(root, 'main.txt'), 'utf8'), 'main');

  if (process.argv.includes('--browser')) {
    await turn(eva, one, { 'a.txt': (await readFile(join(root, 'a.txt'), 'utf8')).replace('line 4\n', 'line four\n'), 'review.txt': 'review\n' });
    browser = await startBrowser();
    await seedOwnedBrowserFixture(bridge, browser, { members: [{ ...eva, status: 'online', memory: [], skills: [], stats: {}, modelAssignment: { mode: 'inherit' } }], messages: { [eva.id]: [{ id: 'one', role: 'user', body: 'Work on one', status: 'complete', time: 'Now' }] } });
    await browser.navigate(`${bridge.origin}/conversations/new?member=${eva.id}`);
    const click = (label, scope = 'document') => browser.evaluate(`(()=>{const button=[...${scope}.querySelectorAll('button')].find(item=>item.innerText.includes(${JSON.stringify(label)}));button?.click();return Boolean(button);})()`);
    const seen = (words, label) => until(() => browser.evaluate(`document.body.innerText.includes(${JSON.stringify(words)})`), label, 30000);
    await seen('changes to review', 'the chat says there are changes to review'); await click('changes to review'); await seen('2 files changed', 'the thread shows what changed');
    const shot = name => browser.screenshot(join(process.cwd(), `.codex-artifacts/thread-copies-${name}.png`)); await mkdir('.codex-artifacts', { recursive: true });
    await click('2 files changed'); await seen('+line four', 'Review shows the lines'); await shot('review');
    await click('Discard'); await seen('Delete these changes?', 'Discard asks first'); await click('Keep');
    await until(() => click('Accept', `document.querySelector('[data-testid="thread-changes"]')`), 'Accept is offered'); await seen('Nothing was committed', 'Accept is confirmed'); await shot('accepted');
    assert.equal(await readFile(join(root, 'review.txt'), 'utf8'), 'review\n'); assert.deepEqual(browser.errors, []);
  }
  console.log(`Thread copies passed with ${zit ? 'Zit' : 'git worktrees'}: two threads at once, saved member unchanged, review, restart, Accept, clash, Discard, Codex, setting off and folders without Git${browser ? ', and the thread sheet' : ''}.`);
} catch (error) { console.error(bridge.logs.split('\n').slice(-25).join('\n')); throw error; }
finally { await browser?.close(); await bridge.close(); }
