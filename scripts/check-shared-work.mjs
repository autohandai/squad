// Memories members share because they learnt them together (ADR-0368), and
// what dreaming does with them.
//
//   1. A private line saved in a channel or group is read by its other
//      members, in any turn, and by nobody else; leaving, switching sharing
//      off or keeping the line private takes it back on the next read.
//   2. The prompt carries what the others learnt in this channel.
//   3. A dream reads what the owner posted to a channel, once per message,
//      and saves it there; it can be run now and undone.
//   4. The person's tools: share with a channel, several at once, combine
//      copies, undo a forget, suggestions, and backup.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemoryService, sharingOf } from '../server/memory/service.mjs';
import { createDreams, createDreamScheduler } from '../server/memory/dreams.mjs';
import { createTeamService } from '../server/team/service.mjs';
import { restoredDreams } from '../server/memory/dreams.mjs';

let checks = 0;
const ok = (value, message) => { assert.ok(value, message); checks++; };
const eq = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks++; };
const dir = await mkdtemp(join(tmpdir(), 'squad-shared-work-'));
const seeded = [{ id: 's1', text: 'Created from Autohand Squad.' }, { id: 's2', text: 'Autohand Skills Source: https://skilled.autohand.ai' }];
const people = [
  { id: 'mara', name: 'Mara', harness: { id: 'claude' }, memory: [...seeded, { id: 'm1', text: 'Team: Priya and Jonas write, and Mara edits.' }, { id: 'm2', text: 'Mara likes short titles.' }], profileFiles: [{ section: 'memory', fileName: 'MEMORY.md', content: 'Durable context for this squad member:\n\n- Created from Autohand Squad.\n\nSkill source: https://skilled.autohand.ai' }] },
  { id: 'priya', name: 'Priya', harness: { id: 'claude' }, memory: [{ id: 'p1', text: 'Docs need a changelog entry.' }] },
  { id: 'jonas', name: 'Jonas', harness: { id: 'claude' }, memory: [{ id: 'j1', text: 'Docs need a changelog entry' }] },
  { id: 'pippa', name: 'Pippa', harness: { id: 'claude' }, memory: [] },
];
let rooms = [{ id: 'writing', name: 'writing-room', memberIds: ['mara', 'priya', 'jonas'] }, { id: 'duo', name: 'Mara and Pippa', kind: 'group', memberIds: ['mara', 'pippa'] }];
let library, remote = '', calls = 0;
const team = createTeamService({ stateDir: dir, rootDir: process.cwd(), bridgeUrl: 'http://127.0.0.1:1', members: async () => people, memoryLibrary: () => library, emit() {} });
let dreams = null;
library = createMemoryService({ stateDir: dir, rootDir: dir, agentsDir: join(dir, 'agents'), members: async () => people, teamStore: team.store, channels: async () => rooms, localMember: async id => id !== remote,
  notes: async () => dreams ? dreams.noteRecords() : [], sharesDreams: async () => false, vectorClient: { request: async () => { throw new Error('no index here'); }, close() {} } });
const thread = { channelId: 'writing', threadId: 't1' };
const at = (memberId, channel = null) => ({ memberId, workspace: '/fixture', channel });
const reads = async (memberId, id) => library.get(id, at(memberId)).then(() => true, () => false);
const call = async (work, name, args) => { const result = await team.dispatch(work.mcpServer.env.AUTOHAND_SQUAD_TEAM_TOKEN, { jsonrpc: '2.0', id: ++calls, method: 'tools/call', params: { name, arguments: args } }); return result.structuredContent || result; };
try {
  // ── 1. Shared where it was learnt ─────────────────────────────────────
  const work = await team.openWork({ memberId: 'mara', runId: 'r1', workspace: '/fixture', channel: thread });
  const saved = await call(work, 'squad_remember', { text: 'The audit triage has seven owners.', scope: 'me' });
  ok(saved.saved && saved.readBy?.includes('writing-room'), 'the member is told who else reads it');
  const id = saved.id;
  eq((await library.get(id)).origin, { channelId: 'writing', threadId: 't1', channelName: 'writing-room' }, 'a memory records where it was learnt');
  eq([await reads('mara', id), await reads('priya', id), await reads('jonas', id), await reads('pippa', id)], [true, true, true, false], 'the other members of that channel read it, and nobody else');
  const view = await library.get(id, at('priya'));
  eq([view.authorName, view.learntIn.name, view.sourceLabel, view.sharedWith, view.tags], ['Mara', 'writing-room', 'From Mara, in #writing-room', [], []], 'with who learnt it and where, and none of its labels');
  for (const change of [() => library.update(id, 'Changed', at('priya')), () => library.forget(id, at('priya')), () => library.curate(id, { title: 'x' }, at('priya')), () => library.shareWithChannel(id, 'writing', at('priya'), true)]) await assert.rejects(change, /only the/i);
  const alone = await call(work, 'squad_remember', { text: 'Mara doubts the second draft.', scope: 'private' });
  eq(await reads('priya', alone.id), false, 'scope private stays with its member, in a channel too');
  const plain = await library.remember({ text: 'Saved in a one-to-one chat.', scope: 'me' }, at('mara'));
  eq([plain.origin, await reads('priya', plain.id)], [undefined, false], 'a memory from a one-to-one chat stays private (ADR-0316)');
  const outside = await library.remember({ text: 'Pippa is not in that channel.', scope: 'me' }, at('pippa', thread));
  eq(outside.origin, undefined, 'a channel the member is not in is never its origin');
  await library.remember({ text: 'Saved in a one-to-one chat', scope: 'me' }, at('mara', thread));
  ok(await reads('priya', plain.id), 'the same line learnt again in the channel is then shared there');

  rooms[0].memberIds = ['mara', 'jonas'];
  eq([await reads('priya', id), await reads('jonas', id)], [false, true], 'leaving the channel takes it back at once');
  rooms[0].memberIds = ['mara', 'priya', 'jonas'];
  remote = 'jonas'; eq(await reads('jonas', id), false, 'a member on another computer reads that computer’s library'); remote = '';
  await library.updateSettings({ shareWork: false });
  eq([await reads('priya', id), await reads('mara', id)], [false, true], 'the squad switch takes everything back');
  await library.updateSettings({ shareWork: true });
  await library.curate(id, { keepPrivate: true }); eq(await reads('priya', id), false, 'one line can be kept private');
  await library.shareWithChannel(id, 'writing'); eq(await reads('priya', id), true, 'and shared again');
  const kept = rooms; rooms = []; eq(await reads('priya', id), false, 'a deleted channel shares nothing'); rooms = kept;

  // ── 2. In the prompt ──────────────────────────────────────────────────
  const inChannel = (await team.openWork({ memberId: 'priya', runId: 'r2', channel: thread })).instructions;
  ok(inChannel.includes('What the others in writing-room learnt here:') && inChannel.includes('- The audit triage has seven owners. (Mara)'), 'a member starts a channel turn with what the others learnt there');
  ok(!inChannel.includes('second draft'), 'without private lines');
  ok(!(await team.openWork({ memberId: 'priya', runId: 'r3' })).instructions.includes('audit triage'), 'a one-to-one turn is not filled with it; recall finds it');
  ok((await call(await team.openWork({ memberId: 'priya', runId: 'r4' }), 'squad_recall', { query: 'audit triage' })).memories.some(item => item.id === id && item.learntIn === 'writing-room'), 'recall says where it was learnt');
  await library.share(alone.id, 'pippa');
  ok((await team.openWork({ memberId: 'pippa', runId: 'r5' })).instructions.includes('Shared with you by teammates:\n- Mara doubts the second draft. (Mara)'), 'a line shared by name reaches that member’s prompt');

  // ── 3. Dreams ─────────────────────────────────────────────────────────
  let clock = Date.parse('2026-12-29T10:00:00Z'), reply = {}, prompts = [], replyFor = {};
  const turn = (agentId, minute, typed, channel) => ({ id: `${agentId}-${minute}`, agentId, person: !channel, typed, startedAt: new Date(clock - 60 * 60_000 + minute * 60_000).toISOString(), channel: channel || null });
  const posted = { channelId: 'writing', threadId: 't2', parentMessageId: 'post-1', channelName: 'writing-room' };
  const runs = [turn('mara', 1, 'Drafts are due on Thursdays.', posted), turn('priya', 2, 'Drafts are due on Thursdays.', posted), turn('jonas', 3, 'Drafts are due on Thursdays.', posted), turn('priya', 4, 'My cat is called Fig.')];
  dreams = createDreams({ stateDir: dir, library, teamStore: team.store, runs: () => runs, members: async () => people, member: async memberId => people.find(item => item.id === memberId), now: () => clock,
    review: async input => { prompts.push([input.member.id, input.prompt]); return JSON.stringify(replyFor[input.member.id] || reply); } });
  eq([(await dreams.pendingFor('mara')).count, (await dreams.pendingFor('priya')).count, (await dreams.pendingFor('jonas')).count], [1, 1, 0], 'one channel message is read by one member, not by everyone it reached');
  await dreams.setSettings('mara', { mode: 'off' });
  eq([(await dreams.pendingFor('priya')).count, (await dreams.pendingFor('jonas')).count], [2, 0], 'the next member reads it when the first does not dream');
  await dreams.setSettings('mara', null);
  replyFor.mara = { add: [{ text: 'Drafts are due on Thursdays.' }], note: [{ topic: 'Deadlines', text: 'Drafts are due on Thursdays' }] };
  const run = await dreams.dream('mara', 'manual');
  eq([run.status, run.added[0].channelName, run.canUndo], ['tidied', 'writing-room', true], 'it saves what was posted there');
  const dreamt = (await library.list()).records.find(item => item.text === 'Drafts are due on Thursdays.' && item.dream);
  eq([dreamt.origin.channelId, await reads('jonas', dreamt.id), await reads('pippa', dreamt.id)], ['writing', true, false], 'with its channel, so the channel’s members read it in any turn');
  const notes = (await library.list({ actor: at('jonas') })).records.filter(item => item.sourceType === 'note');
  eq(notes.map(item => item.text), ['Drafts are due on Thursdays'], 'a note line too');
  eq((await library.list({ actor: at('pippa') })).records.filter(item => item.sourceType === 'note'), [], 'and only there');
  await dreams.setSettings('mara', { mode: 'off' }); // Priya reads the same message now.
  replyFor.priya = { add: [{ text: 'Drafts are due on Thursdays.' }, { text: 'My cat is called Fig.' }] };
  const second = await dreams.dream('priya', 'manual');
  eq([second.added.map(item => item.text), second.rejected.map(item => item.reason)], [['My cat is called Fig.'], ['already remembered by Mara there']], 'a line another member there keeps is not saved twice');
  const cat = (await library.list()).records.find(item => item.text.includes('Fig'));
  eq([cat.origin, await reads('mara', cat.id)], [undefined, false], 'what was typed one to one stays there');
  await dreams.setSettings('mara', null);

  ok(!JSON.stringify(await dreams.record('mara')).includes('"undo"'), 'the kept copies for Undo are not shown to a tool or page');
  const undone = await dreams.undo('mara', run.id);
  eq([undone.restored, undone.kept, await library.get(dreamt.id).then(() => true, () => false), (await dreams.record('mara')).notes], [2, 0, false, {}], 'Undo takes back the line and the note');
  await assert.rejects(dreams.undo('mara', run.id), /already undone/);
  runs.push(turn('mara', 30, 'We do not use the archive bucket any more.'));
  const bucket = await library.remember({ text: 'Exports go to the archive bucket.', scope: 'me' }, at('mara'));
  await library.curate(bucket.id, { tags: ['infra'], keepPrivate: true });
  replyFor.mara = { remove: [{ id: bucket.id, because: 'We do not use the archive bucket any more' }] };
  const third = await dreams.dream('mara', 'manual'); eq(third.removed.length, 1);
  eq((await dreams.undo('mara', third.id)).restored, 1);
  const back = (await library.list()).records.find(item => item.text === 'Exports go to the archive bucket.');
  eq([back.tags, back.keepPrivate], [['infra'], true], 'Undo puts a removed line back with its labels, still private');
  runs.push(turn('mara', 40, 'The build is green on Fridays.'));
  replyFor.mara = { add: [{ text: 'The build is green on Fridays.' }] };
  const fourth = await dreams.dream('mara', 'manual');
  const line = (await library.list()).records.find(item => item.text.startsWith('The build is green'));
  await library.update(line.id, 'The build is green on Mondays.');
  eq([(await dreams.undo('mara', fourth.id)).kept, (await library.get(line.id)).text], [1, 'The build is green on Mondays.'], 'Undo leaves a line the person changed since');

  // Overview and Tidy now.
  runs.push(turn('jonas', 50, 'Jonas may publish on his own.'));
  let busy = false;
  const scheduler = createDreamScheduler({ now: () => clock, members: async () => people.map(item => item.id), settingsFor: dreams.settings, pendingFor: dreams.pendingFor, nearlyFull: async () => false, isBusy: async () => busy, mayRetry: dreams.mayRetry, dream: dreams.dream });
  const state = async memberId => (await dreams.overview({ running: scheduler.running, busy: async () => busy })).members.find(item => item.id === memberId);
  eq([(await state('jonas')).state, (await state('jonas')).waiting, (await state('jonas')).nextAt, (await state('pippa')).state], ['waiting', 1, '2026-12-29T10:05:00.000Z', 'nothing'], 'the overview says what waits, when, and why nothing happens');
  busy = true; eq([(await state('jonas')).state, (await scheduler.runNow('jonas')).started], ['busy', false], 'Tidy now never runs beside the member’s work'); busy = false;
  await dreams.setSettings('jonas', { mode: 'off' });
  eq([(await state('jonas')).state, (await scheduler.runNow('jonas')).started, scheduler.running('jonas')], ['off', true, true], 'the person can ask for one even when it is off');
  eq((await scheduler.runNow('jonas')).started, false, 'never two at once');
  while (scheduler.running('jonas')) await new Promise(done => setTimeout(done, 5));
  eq([(await scheduler.runNow('jonas')).reason, (await dreams.record('jonas')).runs[0].trigger], ['You have typed nothing new to it since its last tidy.', 'manual']);
  ok((await dreams.overview()).runs.every((item, index, all) => !index || all[index - 1].at >= item.at), 'every member’s runs, newest first');

  // ── 4. The person's tools ─────────────────────────────────────────────
  const all = await library.list();
  ok(!all.records.some(item => /Created from Autohand|Skills? source|Durable context/i.test(item.text)), 'what Squad wrote into a new member itself is not a memory');
  eq([all.counts.channels.writing > 0, all.capacity.limit, all.channels.length], [true, 1000, 2]);
  eq(all.records.map(sharingOf).filter(item => item === 'shared').length, all.counts.shared, 'the counts say who reads what');
  eq((await library.list({ channel: 'writing' })).records.every(item => item.origin?.channelId === 'writing' || item.channels?.includes('writing')), true);
  eq((await library.list({ sharing: 'private' })).records.every(item => sharingOf(item) === 'private'), true);
  const suggested = all.suggestions.find(item => item.channelId === 'writing').ids.map(item => all.records.find(record => record.id === item).text).sort();
  eq(suggested, ['Docs need a changelog entry', 'Docs need a changelog entry.', 'Team: Priya and Jonas write, and Mara edits.'], 'older private lines about the channel’s work are suggested, not shared');
  ok(!all.suggestions.some(item => item.channelId === 'duo'), 'a line that names one other member is no evidence of joint work');
  const ids = all.suggestions[0].ids;
  const changedMany = await library.bulk({ ids: [...ids, 'gone'], action: 'channel', channelId: 'writing' });
  eq([changedMany.done.length, changedMany.refused.length], [3, 1], 'several at once, and what was refused is said');
  ok((await team.openWork({ memberId: 'jonas', runId: 'r6', channel: thread })).instructions.includes('Team: Priya and Jonas write, and Mara edits. (Mara)'), 'a profile line shared with the channel reaches its prompts');
  eq((await library.list()).suggestions, [], 'and is not suggested again');
  await library.bulk({ ids, action: 'private' }); eq((await library.list()).suggestions, [], 'nor once it was kept private');
  await assert.rejects(library.bulk({ ids: [], action: 'forget' }), /between 1 and 500/);
  await assert.rejects(library.shareWithChannel((await library.remember({ text: 'Everyone knows this.' })).id, 'writing'), /whole team/);

  const copyA = await library.remember({ text: 'The style guide is final.', scope: 'me' }, at('mara')), copyB = await library.remember({ text: 'The style guide is final', scope: 'me' }, at('pippa'));
  const one = await library.combine([copyA.id, copyB.id]);
  eq([one.id, one.removed, await reads('mara', one.id), await reads('pippa', one.id), await reads('priya', one.id)], [copyA.id, [copyB.id], true, true, false], 'copies become one that the same members read');
  await assert.rejects(library.combine([copyA.id, id]), /same memory/);

  const link = await library.relate({ from: copyA.id, to: id, relation: 'supports', evidence: 'Same week.' });
  await library.curate(copyA.id, { title: 'Style guide' });
  await library.forget(copyA.id);
  const again = await library.unforget(copyA.id);
  const restored = await library.list();
  eq([restored.records.find(item => item.id === again.id).title, restored.links.some(item => item.id === link.id && item.from === again.id)], ['Style guide', true], 'a forgotten memory comes back with its title and links');
  await assert.rejects(library.unforget(copyA.id), /no longer be undone/);
  ok(!(await readFile(join(dir, 'memory', 'library.json'), 'utf8')).includes('forgotten'), 'nothing forgotten is written down');

  // A backup without the channel never opens a channel line to more people.
  const file = { version: 1, notes: { Deadlines: [{ text: 'Drafts are due', at: '2026-12-29T00:00:00Z', dream: true, channelId: 'writing' }] } };
  eq(restoredDreams(file).notes.Deadlines[0], { text: 'Drafts are due', at: '2026-12-29T00:00:00Z' });
  eq(restoredDreams(file, { channelFor: value => `new-${value}` }).notes.Deadlines[0].channelId, 'new-writing');
  console.log(`Shared work checks passed (${checks}).`);
} finally { await rm(dir, { recursive: true, force: true }); }
