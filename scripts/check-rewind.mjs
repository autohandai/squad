#!/usr/bin/env node
// Rewind (ADR-0350) against a real bridge and a disposable engine that keeps
// sessions and writes files: the engine starts afresh knowing only what stayed,
// the whole chat is kept, recall and Dreaming don't bring the rest back, files
// go back when asked, and Undo returns all of it.
import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startBridge, until } from './lib/reliability-browser.mjs';
import { conversationContextMessages } from '../src/lib/chat-sessions.js';
import { canRewindTo, messageRequestId, rewindPlan, rewindRefusal, rewoundDraft, undoneChat } from '../src/lib/rewind.js';
import { typedInRun } from '../server/memory/owner-turn.mjs';
import { historyRecord } from '../server/runs/history.mjs';

// What stays and what leaves.
const row = (id, role, body, extra = {}) => ({ id, role, body, status: 'complete', ...extra });
const sample = [row('chat-1-u', 'user', 'one'), row('chat-1-a', 'agent', 'first'), row('queue-2-u', 'user', 'two'), row('x', 'agent', 'failed', { superseded: true, requestId: 'queue-2' }), row('queue-2-a', 'agent', 'second')];
const plan = rewindPlan(sample, 'queue-2-u');
assert.deepEqual([plan.kept.length, plan.after, plan.requestId, plan.forget], [2, 1, 'queue-2', ['queue-2']]);
assert.equal(rewindPlan(sample, 'chat-1-a'), null); assert.equal(rewindPlan(sample, 'none'), null); assert.equal(messageRequestId({ id: 'note-1' }), '');
assert.equal(canRewindTo(row('u', 'user', 'x', { handoffId: 'h' })), false); assert.equal(canRewindTo(row('shell-u-1', 'user', '!ls')), false);
assert.match(rewindRefusal(sample, { busy: true, name: 'Ana' }), /Ana’s reply/); assert.match(rewindRefusal(sample, { queued: 1 }), /waiting/); assert.equal(rewindRefusal(sample), '');
assert.match(rewindRefusal(Array.from({ length: 401 }, (_, index) => row(`m${index}`, 'user', 'x'))), /too long/);
assert.deepEqual(undoneChat(sample, [sample[0], row('late', 'agent', 'posted')]).messages.map(item => item.id), [...sample.map(item => item.id), 'late']);
{ // A chat at the limit comes back whole; what came since is put away, not both lost.
  const full = Array.from({ length: 400 }, (_, index) => row(`m${index}`, index % 2 ? 'agent' : 'user', 'x'));
  assert.deepEqual([undoneChat(full, [full[0], row('late', 'agent', 'posted')])].map(({ messages, putAway }) => [messages.length, putAway]), [[400, true]]);
  assert.equal(undoneChat(full, [full[0]]).putAway, false);
}
assert.equal(rewoundDraft('two', ' half '), 'two\n\nhalf');
const typed = { typed: 'secret plan', person: true, status: 'completed', id: 'r' };
assert.equal(typedInRun(typed), 'secret plan'); assert.equal(typedInRun({ ...typed, rewound: true }), ''); assert.equal(historyRecord({ ...typed, rewound: true }).rewound, true, 'survives a restart');

let calls, work;
const bridge = await startBridge({ prepare: async directory => {
  calls = join(directory, 'calls.jsonl');
  const fake = join(directory, 'claude-fixture');
  await writeFile(fake, `#!${process.execPath}
const fs=require('node:fs'),path=require('node:path');const args=process.argv.slice(2);
if(args[0]==='--version'){console.log('claude 1.0.0');process.exit(0);}
if(args[0]==='auth'){console.log(JSON.stringify({loggedIn:true,authMethod:'claude.ai',email:'fixture@example.test'}));process.exit(0);}
const at=args.indexOf('--resume'),resume=at>=0?args[at+1]:'',session=resume||'s-'+Date.now().toString(36);
const all=args.join('\\n');fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify({resume,session,all})+'\\n');
const words=all.split('</squad_conversation_replay>').at(-1),write=/WRITE (\\S+) (\\w+)/.exec(words);if(write)fs.writeFileSync(path.join(process.cwd(),write[1]),write[2]);
const emit=x=>console.log(JSON.stringify(x));
emit({type:'system',subtype:'init',session_id:session,model:'claude-fixture'});
emit({type:'assistant',message:{id:'r',content:[{type:'text',text:'Reply '+session}]}});
emit({type:'result',subtype:'success',result:'Reply '+session,session_id:session,usage:{input_tokens:1,output_tokens:1}});
`);
  await chmod(fake, 0o700);
  await mkdir(join(directory, 'claude'), { recursive: true });
  return { CLAUDE_CONFIG_DIR: join(directory, 'claude'), ANTHROPIC_API_KEY: 'fixture-only-no-provider' };
} });
try {
  work = join(await realpath(bridge.directory), 'plain-folder'); await mkdir(work, { recursive: true });
  const agent = { id: 'ana', name: 'Ana', workspace: work, projects: [{ path: work }], harness: { id: 'claude', executablePath: join(bridge.directory, 'claude-fixture') }, permissions: { permissionMode: 'unrestricted' } };
  const saved = await bridge.api('/api/members/ana/channel-access', 'PUT', { agent, profile: '', profilePatch: {} }); assert.equal(saved.success, true, JSON.stringify(saved));
  let chat = [];
  const engine = async () => (await readFile(calls, 'utf8')).trim().split('\n').map(JSON.parse).at(-1);
  const say = async (id, prompt) => {
    const result = await bridge.api('/api/chat', 'POST', { agentId: 'ana', agent, workspace: work, prompt, personPrompt: prompt, personTyped: prompt, typedBy: 'person', requestId: `chat-${id}`, profile: 'Profile', conversationContext: conversationContextMessages(chat) }, 30000);
    assert.equal(result.success, true, JSON.stringify(result).slice(0, 600));
    const at = new Date().toISOString();
    chat = [...chat, row(`chat-${id}-u`, 'user', prompt, { requestId: `chat-${id}`, startedAt: at }), row(`chat-${id}-a`, 'agent', result.data.reply, { requestId: `chat-${id}`, startedAt: at })];
    return engine();
  };
  const text = name => readFile(join(work, name), 'utf8').catch(() => null);

  const first = await say(1, 'Remember the kiwi. WRITE plan.md one');
  assert.equal(first.resume, ''); assert.doesNotMatch(first.all, /squad_conversation_replay/, 'a new chat has nothing to replay');
  const second = await say(2, 'Now the pelican. WRITE plan.md two');
  assert.equal(second.resume, first.session); assert.doesNotMatch(second.all, /squad_conversation_replay/, 'a resumed session is not told again');
  await say(3, 'And WRITE extra.md three');
  assert.deepEqual([await text('plan.md'), await text('extra.md')], ['two', 'three']);

  const target = rewindPlan(chat, 'chat-2-u'), url = '/api/members/ana/rewind';
  const look = await until(async () => (await bridge.api(`${url}?requestId=chat-2`)).data?.files, 'the files of the finished turns');
  assert.deepEqual(look.files.map(item => `${item.path} ${item.change}`).sort(), ['extra.md removed', 'plan.md restored']);
  assert.equal((await bridge.api(`${url}?requestId=unknown`)).data.files, null);
  assert.equal((await bridge.api(url, 'POST', { current: { messages: [] }, files: true, requestId: 'chat-2' })).success, false);
  assert.equal(await text('plan.md'), 'two', 'a refused rewind touches nothing');
  assert.equal((await bridge.api(url, 'POST', { current: { messages: chat }, files: true, requestId: 'unknown' })).success, false);
  assert.equal((await bridge.api('/api/members/ana/chats')).data.chats.length, 0, 'nor puts the chat away');

  const done = await bridge.api(url, 'POST', { current: { messages: chat, harness: 'claude', workspace: work }, requestId: target.requestId, forget: target.forget, files: true });
  assert.equal(done.success, true, JSON.stringify(done)); assert.equal(done.data.files.total, 2);
  assert.deepEqual([await text('plan.md'), await text('extra.md')], ['one', null]);
  const listed = (await bridge.api('/api/members/ana/chats')).data.chats;
  assert.equal(listed.length, 1); assert.equal(listed[0].messageCount, 6, 'the whole chat is kept');
  assert.doesNotMatch((await bridge.api('/api/members/ana/recall')).data.text, /previous chats/i, 'recall says nothing of it');
  const whole = chat; chat = target.kept;
  const after = await say(4, 'What do you remember?');
  assert.equal(after.resume, '', 'a fresh engine session');
  assert.match(after.all, /squad_conversation_replay/); assert.match(after.all, /kiwi/); assert.doesNotMatch(after.all, /pelican/, 'what was rewound is gone from everything the engine is sent');

  // Undo: session, chat and files.
  const back = await bridge.api(`/api/members/ana/chats/${done.data.chat.id}/open`, 'POST', { current: null, files: done.data.files.id });
  assert.equal(back.success, true, JSON.stringify(back)); assert.equal(back.data.chat.messages.length, 6);
  assert.deepEqual([await text('plan.md'), await text('extra.md')], ['two', 'three']);
  assert.equal((await bridge.api('/api/members/ana/chats')).data.chats.length, 0);
  chat = whole;
  assert.equal((await say(5, 'Carry on')).resume, first.session, 'the engine continues the original session');

  // Without files, only the chat goes back.
  const only = await bridge.api(url, 'POST', { current: { messages: chat }, requestId: 'chat-1', forget: [], files: false });
  assert.equal(only.data.files, null); assert.equal(await text('plan.md'), 'two');
  chat = []; const fresh = await say(6, 'Hello'); assert.equal(fresh.resume, ''); assert.doesNotMatch(fresh.all, /squad_conversation_replay|kiwi/);
  console.log('PASS rewind: a fresh session knows only what stayed; the chat is kept and hidden from recall; files go back on request; Undo returns the chat, session and files.');
} catch (error) { console.error(bridge.logs.slice(-3000)); throw error; }
finally { await bridge.close(); }
