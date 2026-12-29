// Dreaming (ADR-0293): a member tidies its own memory between chats, in a
// session of its own, and fixed checks decide what it may save.
//
//   1. The rules: what it adds quotes the person's own typed words (pasted
//      text, replies and other members never count), it never rewrites a
//      line except to put a passed date in the past tense, moves are word
//      for word into a topic note with one pointer line per topic, and size
//      limits hold. A rejected proposal is logged, never applied.
//   2. When it runs, on a fake clock: idle for N minutes (15 by default),
//      after every turn, once memory is nearly full, never twice at once
//      for one member, never while the member is busy, never when off.
//   3. The record: each run is logged with what was added, removed, moved
//      and rejected; the checkpoint moves only when the run succeeded; the
//      changes go through the same memory service the squad_* MCP tools use,
//      and notes are collected into the memory library.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DEFAULT_DREAMING, memoryAuthor, memoryNearlyFull, minutesLabel, normalizeDreamSettings, notePointer, noteTopic, typedText, validateDream } from '../src/lib/dreaming.js';
import { createDreamScheduler, createDreams, dreamPrompt, parseDreamProposal, retryDue } from '../server/memory/dreams.mjs';
import { createMemoryService } from '../server/memory/service.mjs';
import { createTeamStore, TEAM_MEMORY_LIMIT } from '../server/team/store.mjs';
import { createTeamService } from '../server/team/service.mjs';
import { collectMemories } from '../server/memory/collect.mjs';
import { OWNER_TURN, markOwnerTurn } from '../server/memory/owner-turn.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseBackup, streamBackup } from '../packages/squad-portable/index.mjs';
import { ensureDataset, stageDataset, readDataset } from '../server/ownership/datasets.mjs';
import { ownerKey } from '../server/ownership/identity.mjs';
import { OwnedAgentRepository } from '../server/ownership/repository.mjs';
import { planRestore, materializeRestore } from '../server/ownership/restore.mjs';
import { createProjectObserverReview } from '../server/project-observer-review.mjs';

let checks = 0;
const ok = (value, message) => { assert.ok(value, message); checks++; };
const eq = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks++; };

// ── 1. Settings ─────────────────────────────────────────────────────────
eq(DEFAULT_DREAMING, { mode: 'idle', idleMinutes: 15 }, 'idle for 15 minutes is the default');
eq(normalizeDreamSettings({ mode: 'turn' }), { mode: 'turn', idleMinutes: 15 }, 'after every turn keeps the default interval');
eq(normalizeDreamSettings({ mode: 'idle', idleMinutes: 45 }), { mode: 'idle', idleMinutes: 45 }, 'the interval is configurable');
eq(normalizeDreamSettings({ mode: 'idle', idleMinutes: 0 }), { mode: 'idle', idleMinutes: 1 }, 'at least one minute');
eq(normalizeDreamSettings({ mode: 'idle', idleMinutes: 99999 }), { mode: 'idle', idleMinutes: 1440 }, 'at most a day');
eq(normalizeDreamSettings({ mode: 'sometimes' }, { mode: 'off', idleMinutes: 20 }), { mode: 'off', idleMinutes: 20 }, 'an unknown mode falls back to the default given');
ok(memoryNearlyFull(Math.ceil(TEAM_MEMORY_LIMIT * 0.9), TEAM_MEMORY_LIMIT), 'nine tenths of the limit is nearly full');
ok(!memoryNearlyFull(10, TEAM_MEMORY_LIMIT), 'ten lines is not nearly full');

// ── 2. Only the person's typed words ────────────────────────────────────
const pasteBlock = 'Error: build failed at step 4 because the cache was stale';
eq(typedText(`My dog is called Pixel.\n${pasteBlock}\nPlease keep replies short.`, [pasteBlock]).replace(/\s+/g, ' ').trim(), 'My dog is called Pixel. Please keep replies short.', 'pasted text is taken out of what the person typed');
eq(typedText('Nothing pasted here', []), 'Nothing pasted here');
eq(typedText('Pasted only', ['Pasted only']).trim(), '', 'a message that is all paste has no typed words');

const today = '2026-11-30';
const memory = [
  { id: 'tm_1', text: 'I am flying to Sydney on 3 November 2026.' },
  { id: 'tm_2', text: 'The launch is on 12 December 2026.' },
  { id: 'tm_3', text: 'Use the staging bucket for exports.' },
  { id: 'tm_4', text: 'The design review is every Tuesday at 10am with Ana and Tom.' },
  { id: 'tm_5', text: `${'Travel'}: see the note “Travel”.` },
  { id: 'tm_6', text: 'The offsite is on 1 October 2026 in Napier.' },
];
const typed = [
  'Please keep replies short and in plain English.',
  'We stopped using the staging bucket, exports go to the archive bucket now.',
  'My partner Sam is allergic to peanuts, so no peanut recipes.',
];
const notes = { Travel: ['Book aisle seats on long flights.'] };
const result = validateDream({
  today, memory, notes, typed,
  proposal: {
    add: [
      { text: 'Please keep replies short and in plain English.' },                // verbatim: kept
      { text: 'Igor prefers short replies.' },                                     // a paraphrase: rejected
      { text: 'Error: build failed at step 4 because the cache was stale' },      // pasted, not typed: rejected
      { text: 'short' },                                                           // one word cut out of a sentence
      { text: 'Please keep replies short and in plain English.' },                // same again: rejected
    ],
    remove: [
      { id: 'tm_3', because: 'We stopped using the staging bucket' },              // out of date, with the person's words: kept
      { id: 'tm_4', because: 'the review moved' },                                 // reason not in typed text: rejected
      { id: 'tm_404', because: 'We stopped using the staging bucket' },            // no such line
      { id: 'tm_5', because: 'We stopped using the staging bucket' },              // a note pointer stays while its note does
    ],
    pastTense: [
      { id: 'tm_1', text: 'I was flying to Sydney on 3 November 2026.' },          // passed date, is/am→was: kept
      { id: 'tm_2', text: 'The launch was on 12 December 2026.' },                 // date not passed: rejected
      { id: 'tm_6', text: 'The offsite was on 1 October 2026 in Rotorua.' },     // rewrites a word too: rejected
    ],
    move: [
      { id: 'tm_4', topic: 'Meetings' },                                           // moved word for word
      { id: 'tm_1', topic: 'Travel' },                                             // already changed this run: rejected
    ],
    note: [
      { topic: 'Family', text: 'My partner Sam is allergic to peanuts' },          // verbatim into a note
      { topic: 'Family', text: 'Sam hates peanuts' },                              // paraphrase: rejected
      { topic: '../../etc', text: 'My partner Sam is allergic to peanuts' },        // a topic is cleaned to words
    ],
  },
});
eq(result.add.map(item => item.text), ['Please keep replies short and in plain English.'], 'only the verbatim typed quote is added');
eq(result.remove.map(item => item.id), ['tm_3'], 'removal needs the person\'s own words saying it is out of date');
eq(result.tense, [{ id: 'tm_1', from: memory[0].text, to: 'I was flying to Sydney on 3 November 2026.' }], 'only a passed date is put in the past tense, and nothing else changes');
eq(result.move, [{ id: 'tm_4', topic: 'Meetings', text: memory[3].text }], 'a move carries the line word for word, never the model\'s wording');
eq(result.note.map(item => [item.topic, item.text]), [['Family', 'My partner Sam is allergic to peanuts'], ['etc', 'My partner Sam is allergic to peanuts']], 'a note line quotes the person; a topic is cleaned to plain words');
const reasons = result.rejected.map(item => `${item.kind}:${item.reason}`);
for (const expected of ['add:not the person\'s own words', 'add:part of a sentence', 'add:already remembered', 'remove:not the person\'s own words', 'remove:no such memory', 'remove:points to a note', 'pastTense:the date has not passed', 'pastTense:changes more than the tense', 'move:already changed in this run', 'note:not the person\'s own words']) {
  ok(reasons.includes(expected), `rejected and logged: ${expected} (got ${reasons.join(', ')})`);
}
eq(result.rejected.filter(item => item.kind === 'add').length, 4, 'every rejected add is logged');
eq(notePointer('Travel'), memory[4].text, 'one pointer line per topic, in one fixed wording');
eq(noteTopic('  meetings & 1:1s!! '), 'meetings 1 1s', 'topics are plain words');
eq(noteTopic('x'.repeat(80)).length, 40, 'topics are short');

// Limits.
const many = validateDream({ today, memory: [], notes: {}, typed: ['one two three four five six seven eight nine ten'], proposal: { add: Array.from({ length: 40 }, (_, i) => ({ text: `one two three ${i}` })) } });
ok(many.rejected.some(item => item.reason === 'too many changes in one run'), 'a run makes at most a bounded number of changes');
const long = 'word '.repeat(150).trim();
eq(validateDream({ today, memory: [], notes: {}, typed: [long], proposal: { add: [{ text: long }] } }).rejected[0]?.reason, 'longer than a memory line', 'a line over the memory limit is refused (move detail to a note instead)');
const secret = 'my api key is sk-abcdefghijklmnopqrstuvwxyz123456';
eq(validateDream({ today, memory: [], notes: {}, typed: [secret], proposal: { add: [{ text: secret }] } }).rejected[0]?.reason, 'looks like a secret', 'secrets are never remembered, even when typed');
const fullNotes = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`Topic ${i}`, ['a line']]));
eq(validateDream({ today, memory: [{ id: 'm', text: 'A detail to move somewhere' }], notes: fullNotes, typed: [], proposal: { move: [{ id: 'm', topic: 'One more' }] } }).rejected[0]?.reason, 'too many notes', 'topics are bounded');
eq(validateDream({ today, memory: [], notes: {}, typed: [], proposal: 'nonsense' }).rejected, [], 'an empty or malformed proposal changes nothing');

// A short quote is kept when it says something and is a whole sentence of the person's.
const said = (message, text = message) => validateDream({ today, memory: [], notes: {}, typed: [message], proposal: { add: [{ text }] } }).rejected[0]?.reason || 'kept';
for (const message of ['I’m vegan.', "I'm vegan", 'No meetings!', 'Vegan.', 'Exports go to the archive bucket. I’m vegan.']) eq(said(message, message.includes('archive') ? 'I’m vegan.' : message), 'kept', `kept: ${message}`);
for (const message of ['ok thanks', 'OK, thanks!', 'ok thank you so much', 'yes please', 'Sounds good.', 'go ahead', 'lgtm', 'hi there', 'no', 'great, perfect']) eq(said(message), 'nothing to remember', `not a memory: ${message}`);
eq(said('I’m not vegan.', 'vegan'), 'part of a sentence', 'a word cut out of a sentence, which would drop the “not”');
eq(said('I don’t like peanuts.', 'like peanuts'), 'part of a sentence', 'nor two');

// One minute is singular.
eq([minutesLabel(1), minutesLabel(15)], ['1 minute', '15 minutes']);
eq([minutesLabel(1, 'quiet'), minutesLabel(2, 'quiet')], ['1 quiet minute', '2 quiet minutes']);

// A line the dream put in the past tense is not wholly the person's any more.
eq(memoryAuthor({ authorName: 'You' }), 'You');
eq(memoryAuthor({ authorName: 'You', editedBy: { via: 'dream', name: 'Eva' } }), 'You, edited by Eva’s dream');
eq(memoryAuthor({ authorName: 'You', editedBy: { via: 'dream', name: '' } }), 'You, edited by a dream');

// Parsing the engine's answer.
eq(parseDreamProposal('```json\n{"add":[{"text":"x"}]}\n```'), { add: [{ text: 'x' }] });
eq(parseDreamProposal({ result: { add: [] } }), { add: [] }, 'the Blueprint answer shape');
assert.throws(() => parseDreamProposal('I tidied things up!'), /no structured/); checks++;
ok(dreamPrompt({ member: { name: 'Eva' }, memory, notes, typed, today, nearlyFull: true }).includes('nearly full'), 'the prompt says when memory is nearly full');

// ── 3. When it runs (fake clock) ────────────────────────────────────────
const MIN = 60_000;
function fakeScheduler({ mode = 'idle', idleMinutes = 15, pending = { count: 1, lastAt: 0 }, full = false, busy = false, slow = false } = {}) {
  let t = 0;
  const started = [];
  let release;
  const scheduler = createDreamScheduler({
    now: () => t,
    members: async () => ['eva'],
    settingsFor: async () => ({ mode, idleMinutes }),
    pendingFor: async () => pending,
    nearlyFull: async () => full,
    isBusy: () => busy,
    dream: async (id, trigger) => { started.push(trigger); if (slow) await new Promise(done => { release = done; }); },
  });
  return { scheduler, started, advance: ms => { t += ms; }, set: patch => Object.assign(pending, patch), release: () => release?.(), setBusy: value => { busy = value; } };
}
{
  const f = fakeScheduler();
  await f.scheduler.tick(); eq(f.started, [], 'idle: nothing before the quiet time');
  f.advance(14 * MIN); await f.scheduler.tick(); eq(f.started, [], 'idle: not at 14 minutes');
  f.advance(1 * MIN); await f.scheduler.tick(); eq(f.started, ['idle'], 'idle: runs after 15 quiet minutes');
  f.set({ count: 0 }); f.advance(30 * MIN); await f.scheduler.tick(); eq(f.started, ['idle'], 'idle: nothing new from the person, nothing to do');
  await f.scheduler.noteTurn('eva'); eq(f.started, ['idle'], 'idle: a turn does not start one by itself');
}
{
  const f = fakeScheduler({ idleMinutes: 45 });
  f.advance(15 * MIN); await f.scheduler.tick(); eq(f.started, [], 'a 45-minute setting waits past 15');
  f.advance(30 * MIN); await f.scheduler.tick(); eq(f.started, ['idle'], 'and runs at 45');
}
{
  const f = fakeScheduler({ mode: 'turn' });
  await f.scheduler.noteTurn('eva'); eq(f.started, ['turn'], 'every turn: runs when a turn ends');
  f.advance(60 * MIN); await f.scheduler.tick(); eq(f.started, ['turn'], 'every turn: the idle clock does not also run it');
}
{
  const f = fakeScheduler({ full: true });
  await f.scheduler.noteTurn('eva'); eq(f.started, ['full'], 'nearly full: runs at the end of a turn without waiting for quiet');
}
{
  const f = fakeScheduler({ mode: 'off', full: true });
  f.advance(60 * MIN); await f.scheduler.tick(); await f.scheduler.noteTurn('eva'); eq(f.started, [], 'off means off, even when memory is nearly full');
}
{
  const f = fakeScheduler({ busy: true });
  f.advance(60 * MIN); await f.scheduler.tick(); eq(f.started, [], 'never while the member is working');
  f.setBusy(false); await f.scheduler.tick(); eq(f.started, ['idle'], 'and runs once it is free');
}
{
  const f = fakeScheduler({ mode: 'turn', slow: true });
  void f.scheduler.noteTurn('eva');
  await new Promise(done => setImmediate(done));
  await f.scheduler.noteTurn('eva'); await f.scheduler.noteTurn('eva');
  eq(f.started, ['turn'], 'runs never overlap for one member');
  ok(f.scheduler.running('eva'), 'the member reads as dreaming while it runs');
  f.release(); await new Promise(done => setImmediate(done));
  ok(!f.scheduler.running('eva'), 'and not afterwards');
  const next = f.scheduler.noteTurn('eva');
  await new Promise(done => setImmediate(done));
  eq(f.started, ['turn', 'turn'], 'the next one runs after the first finished');
  f.release(); await next;
}

{
  // Failures back off: 1 hour, then 4 hours, then stop, until the person
  // types something new or the member's engine or fallbacks change.
  const HOUR = 60 * MIN, at0 = Date.parse('2026-11-30T09:00:00Z'), iso = ms => new Date(ms).toISOString();
  const failure = (count, at = at0) => ({ count, at: iso(at), lastAt: iso(at0 - MIN), engine: 'claude|' , reason: 'Claude is overloaded.' });
  const due = (f, after, patch = {}) => retryDue(f, { lastAt: at0 - MIN, engine: 'claude|', now: at0 + after, ...patch });
  ok(due(null, 0), 'no failure: due');
  ok(!due(failure(1), HOUR - MIN), 'one failure: not before an hour');
  ok(due(failure(1), HOUR), 'one failure: due after an hour');
  ok(!due(failure(2), 4 * HOUR - MIN), 'two failures: not before four hours');
  ok(due(failure(2), 4 * HOUR), 'two failures: due after four hours');
  ok(!due(failure(3), 1000 * HOUR), 'three failures: stopped');
  ok(due(failure(3), MIN, { lastAt: at0 + MIN }), 'stopped until the person types something new');
  ok(due(failure(3), MIN, { engine: 'codex|' }), 'or the engine or fallbacks change');
  // The scheduler asks before starting.
  let allowed = false; const started = [];
  const scheduler = createDreamScheduler({ now: () => at0 + HOUR, members: async () => ['eva'], settingsFor: async () => ({ mode: 'idle', idleMinutes: 15 }), pendingFor: async () => ({ count: 1, lastAt: at0 }), nearlyFull: async () => false, mayRetry: async () => allowed, dream: async (id, trigger) => { started.push(trigger); } });
  await scheduler.tick(); eq(started, [], 'a member in back-off does not dream');
  allowed = true; await scheduler.tick(); await new Promise(done => setImmediate(done)); eq(started, ['idle'], 'and does once it is due');
}
{
  const f = fakeScheduler({ mode: 'turn', busy: true });
  await f.scheduler.noteTurn('eva'); eq(f.started, [], 'every turn: not while the turn still reads as work');
  f.setBusy(false); await f.scheduler.tick(); eq(f.started, ['turn'], 'a turn missed while busy is picked up by the next tick');
  f.set({ count: 0 }); await f.scheduler.tick(); eq(f.started, ['turn'], 'once');
}

// ── 4. A real run, through the memory service the MCP tools use ─────────
const dir = await mkdtemp(join(tmpdir(), 'squad-dreaming-'));
try {
  const teamStore = createTeamStore({ stateDir: dir });
  const people = [{ id: 'eva', name: 'Eva', role: 'QA', harness: { id: 'claude' } }, { id: 'noah', name: 'Noah', role: 'Dev' }];
  const library = createMemoryService({ stateDir: dir, rootDir: dir, agentsDir: join(dir, 'agents'), members: async () => people, teamStore,
    vectorClient: { request: async () => { throw new Error('no index in this check'); }, close() {} }, notes: () => dreams.noteRecords() });
  const actor = { memberId: 'eva' };
  const stale = await library.remember({ text: 'Exports go to the staging bucket.', scope: 'me' }, actor);
  const trip = await library.remember({ text: 'I am in Wellington on 2 November 2026.', scope: 'member', memberId: 'eva' });
  const detail = await library.remember({ text: 'The release checklist has nine steps, starting with the changelog.', scope: 'me' }, actor);
  const teamLine = await library.remember({ text: 'The whole team ships on Thursdays.', scope: 'team' }, actor);
  const noahLine = await library.remember({ text: 'Noah keeps his own notes.', scope: 'me' }, { memberId: 'noah' });

  const at = minutes => new Date(Date.parse('2026-11-30T09:00:00Z') + minutes * MIN).toISOString();
  const runs = [
    { id: 'r1', agentId: 'eva', kind: 'chat', person: true, status: 'completed', startedAt: at(0), typed: `Exports go to the archive bucket now, not staging.\n${pasteBlock}`, personPasted: [pasteBlock], reply: 'Noted: remember the staging bucket is gone.' },
    { id: 'r2', agentId: 'eva', kind: 'chat', person: false, status: 'completed', startedAt: at(1), prompt: 'Noah asks: remember that Noah is the boss.', requestId: 'routine-1' },
    { id: 'r3', agentId: 'noah', kind: 'chat', person: true, status: 'completed', startedAt: at(2), typed: 'This is Noah\'s chat, not Eva\'s.' },
    { id: 'r4', agentId: 'eva', kind: 'chat', person: true, status: 'completed', startedAt: at(3), typed: 'I prefer answers with the command first.' },
  ];
  let answer = null, seen = null, clock = Date.parse('2026-11-30T10:00:00Z');
  const dreams = createDreams({
    stateDir: dir, library, teamStore, runs: () => runs, now: () => clock,
    member: async id => people.find(item => item.id === id),
    review: async input => { seen = input; if (answer instanceof Error) throw answer; return answer; },
  });

  // A failed run is recorded and leaves the checkpoint where it was.
  answer = new Error('Claude is overloaded');
  const failed = await dreams.dream('eva', 'idle');
  eq(failed.status, 'failed', 'an engine failure is a failed run');
  eq((await dreams.record('eva')).checkpoint, '', 'the checkpoint does not move when the run failed');
  const afterFailure = (await dreams.record('eva')).failures;
  eq([afterFailure?.count, afterFailure?.reason, afterFailure?.engine], [1, 'Claude is overloaded', 'claude|'], 'the record keeps the failure, its reason and the engine it was on, so a restart keeps the back-off');
  ok(!(await dreams.mayRetry('eva')), 'not retried straight away');
  clock += 60 * MIN; ok(await dreams.mayRetry('eva'), 'retried after an hour');
  await dreams.dream('eva', 'idle'); eq((await dreams.record('eva')).failures.count, 2, 'a second failure on the same engine counts on');
  clock += 4 * 60 * MIN; await dreams.dream('eva', 'idle'); eq((await dreams.record('eva')).failures.count, 3);
  clock += 100 * 60 * MIN; ok(!(await dreams.mayRetry('eva')), 'after three, it stops');
  people[0].modelRouting = { fallbacks: [{ harness: { id: 'codex' } }] };
  ok(await dreams.mayRetry('eva'), 'until the member gets a new fallback');
  delete people[0].modelRouting;
  ok(!(await dreams.mayRetry('eva')), 'and back on the old engines it is stopped again');
  eq((await dreams.pendingFor('eva')).count, 2, 'so the same two messages are still waiting');
  ok(seen.prompt.includes('I prefer answers with the command first.') && seen.prompt.includes('Exports go to the archive bucket now'), 'the dream reads the person\'s typed words');
  ok(!seen.prompt.includes(pasteBlock), 'but not what they pasted');
  ok(!seen.prompt.includes('Noah is the boss') && !seen.prompt.includes('Noah\'s chat'), 'nor another member, an automation, or another member\'s chat');
  ok(!seen.prompt.includes('Noted: remember'), 'nor the member\'s own replies');
  ok(seen.prompt.includes(stale.id) && !seen.prompt.includes(teamLine.id) && !seen.prompt.includes(noahLine.id), 'it sees only its own private memory');
  ok(seen.envelope?.outputSchema && seen.envelope.artifacts.length > 1, 'Autohand members get the same request as a tool-free answer envelope');

  // A successful run applies only what passes the checks.
  answer = JSON.stringify({
    add: [{ text: 'I prefer answers with the command first.' }, { text: 'Eva\'s person loves long answers.' }],
    remove: [{ id: stale.id, because: 'Exports go to the archive bucket now' }, { id: teamLine.id, because: 'Exports go to the archive bucket now' }],
    pastTense: [{ id: trip.id, text: 'I was in Wellington on 2 November 2026.' }],
    move: [{ id: detail.id, topic: 'Release' }],
    note: [{ topic: 'Storage', text: 'Exports go to the archive bucket now' }],
  });
  clock += 5 * MIN;
  const run = await dreams.dream('eva', 'idle');
  eq(run.status, 'tidied');
  eq(run.trigger, 'idle');
  eq(run.messages, 2, 'two of the person\'s messages were read');
  eq(run.added.map(item => item.text), ['I prefer answers with the command first.', notePointer('Release')], 'added: the quote and the one pointer line for the new note');
  eq(run.removed.map(item => [item.text, item.reason]), [[stale.text, 'out of date'], [detail.text, 'moved to Release']], 'removed: out of date, and moved into a note');
  eq(run.changed, [{ from: trip.text, to: 'I was in Wellington on 2 November 2026.' }], 'changed: a passed date put in the past tense');
  eq(run.noted.map(item => [item.topic, item.text]), [['Release', detail.text], ['Storage', 'Exports go to the archive bucket now']], 'noted: the moved line word for word and a quoted line');
  eq(run.rejected.map(item => item.reason).sort(), ['no such memory', 'not the person\'s own words'], 'rejected and logged: a paraphrase and someone else\'s line');
  const mine = (await teamStore.memoryFor('eva')).filter(entry => entry.scope === 'member' && entry.memberId === 'eva').map(entry => entry.text).sort();
  eq(mine, ['I prefer answers with the command first.', 'I was in Wellington on 2 November 2026.', notePointer('Release')].sort(), 'the team store holds exactly the tidied memory');
  ok((await teamStore.read()).memory.some(entry => entry.id === teamLine.id), 'a team line is never touched');
  ok((await teamStore.read()).memory.some(entry => entry.id === noahLine.id), 'another member\'s memory is never touched');
  ok((await teamStore.read()).memory.find(entry => entry.text === 'I prefer answers with the command first.')?.authorId === 'eva', 'saved as the member, the way squad_remember saves');

  const edited = (await teamStore.read()).memory.find(entry => entry.id === trip.id);
  eq([edited.authorName, edited.editedBy?.memberId, edited.editedBy?.name, edited.editedBy?.via], ['You', 'eva', 'Eva', 'dream'], 'the person’s line says the dream edited it');
  eq((await library.get(trip.id)).sourceLabel, 'Saved by you, edited by a dream', 'and so does the memory library');
  eq((await teamStore.read()).memory.find(entry => entry.text === 'I prefer answers with the command first.').editedBy, undefined, 'an untouched line carries no edit');
  const record = await dreams.record('eva');
  eq(record.checkpoint, at(3), 'the checkpoint moves to the newest message read');
  eq(record.failures, null, 'a run that worked clears the failure');
  eq((await dreams.pendingFor('eva')).count, 0, 'nothing waits after a successful run');
  eq(record.runs.map(item => item.status), ['tidied', 'failed', 'failed', 'failed'], 'the record keeps every run, newest first');
  eq(record.notes.Release.map(line => line.text), [detail.text]);
  eq(record.settings, DEFAULT_DREAMING, 'a member without its own setting uses the squad default');
  if (process.platform !== 'win32') eq(((await stat(join(dir, 'memory', 'dreams', 'eva.json'))).mode & 0o777), 0o600, 'the record is private to this user');

  // Notes are collected into the memory library, so squad_search_memory and squad_read_memory reach them.
  const listed = await library.list({ actor, query: 'checklist' });
  const note = listed.records.find(item => item.sourceType === 'note');
  ok(note && note.title === 'Release' && note.text.includes(detail.text), 'a note is a searchable memory for its member');
  eq((await library.list({ actor: { memberId: 'noah' }, query: 'checklist' })).records.filter(item => item.sourceType === 'note').length, 0, 'and private to that member');

  // The record through the member's own MCP server: squad_dream_log, read-only, its own record only.
  const team = createTeamService({ stateDir: join(dir, 'team-service'), rootDir: process.cwd(), bridgeUrl: 'http://127.0.0.1:1', members: async () => people, memoryLibrary: () => library, dreams: () => dreams, emit: () => {} });
  const work = await team.openWork({ memberId: 'eva', runId: 'dream-proof' });
  const mcp = async (name, args = {}) => team.dispatch(work.mcpServer.env.AUTOHAND_SQUAD_TEAM_TOKEN, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  ok((await team.dispatch(work.mcpServer.env.AUTOHAND_SQUAD_TEAM_TOKEN, { jsonrpc: '2.0', id: 0, method: 'tools/list' })).tools.find(tool => tool.name === 'squad_dream_log')?.annotations?.readOnlyHint, 'squad_dream_log is listed as read-only');
  const log = (await mcp('squad_dream_log', { limit: 1 })).structuredContent;
  eq([log.runs.length, log.runs[0].status, log.checkpoint, log.notes.sort()], [1, 'tidied', at(3), ['Release', 'Storage']], 'squad_dream_log returns the member\'s own runs, checkpoint and note topics');
  const found = (await mcp('squad_search_memory', { query: 'release checklist' })).structuredContent;
  ok(found.memories.some(item => item.id.startsWith('note:')), 'squad_search_memory finds the note the dream wrote');

  // The person editing the line makes it theirs again.
  await library.update(trip.id, 'I was in Wellington in November.');
  eq((await teamStore.read()).memory.find(entry => entry.id === trip.id).editedBy, undefined, 'the person’s own edit clears the mark');

  // A run with nothing new from the person does nothing and says so.
  const idle = await dreams.dream('eva', 'idle');
  eq(idle.status, 'nothing', 'nothing new: no engine call');

  // An answer the checks reject entirely still moves the checkpoint (the run worked).
  runs.push({ id: 'r5', agentId: 'eva', kind: 'chat', person: true, status: 'completed', startedAt: at(10), typed: 'thanks' });
  answer = JSON.stringify({ add: [{ text: 'Eva was thanked warmly today.' }] });
  const rejectedOnly = await dreams.dream('eva', 'turn');
  eq([rejectedOnly.status, rejectedOnly.rejected.length], ['nothing', 1], 'nothing applied, one rejection logged');
  eq((await dreams.record('eva')).checkpoint, at(10));

  // Settings: a squad-wide default in the memory library settings, a member override in its record.
  await library.updateSettings({ dreaming: { mode: 'turn', idleMinutes: 30 } });
  eq((await dreams.settings('noah')).mode, 'turn', 'the squad default reaches members without their own setting');
  await dreams.setSettings('eva', { mode: 'idle', idleMinutes: 5 });
  eq(await dreams.settings('eva'), { mode: 'idle', idleMinutes: 5 }, 'a member keeps its own setting');
  await dreams.setSettings('eva', null);
  eq(await dreams.settings('eva'), { mode: 'turn', idleMinutes: 30 }, 'clearing it follows the squad default again');
  await assert.rejects(dreams.setSettings('../x', { mode: 'off' }), /Choose a member/); checks++;

  // Nearly full is the team store's own limit.
  ok(!(await dreams.nearlyFull('eva')), 'a few lines are not nearly full');

  // The record keeps a bounded number of runs.
  eq((await dreams.record('eva')).runs.length, 5, 'a check with nothing new to read is not a run in the record');
  answer = '{}';
  for (let i = 0; i < 60; i++) {
    runs.push({ id: `rx${i}`, agentId: 'eva', kind: 'chat', person: true, status: 'completed', startedAt: at(20 + i), typed: `message number ${i}` });
    await dreams.dream('eva', 'idle');
  }
  ok((await dreams.record('eva')).runs.length <= 50, 'the record keeps the newest 50 runs');
  const raw = JSON.parse(await readFile(join(dir, 'memory', 'dreams', 'eva.json'), 'utf8'));
  eq(raw.version, 1);
} finally {
  await rm(dir, { recursive: true, force: true });
}

// ── 5. Dreams leave Claude's plan mode; the observer keeps it ───────────
{
  const flags = '--tools --safe-mode --strict-mcp-config --no-session-persistence --disable-slash-commands --restricted';
  const argsFor = async options => {
    let seen;
    const review = createProjectObserverReview({ ...options, readiness: async () => ({ executablePath: process.execPath, version: '1.0.0' }), execCommand: async () => ({ stdout: flags }), runHarness: async input => { seen = input.args; return { events: [{ type: 'message_end', content: '{}' }] }; } });
    await review({ member: { id: 'eva', harness: { id: 'claude', model: 'haiku' } }, prompt: 'x', observation: { evidence: [] } });
    return seen;
  };
  const observer = await argsFor({}), dream = await argsFor({ planMode: false });
  eq(observer[observer.indexOf('--permission-mode') + 1], 'plan', 'the project observer is unchanged');
  eq(dream[dream.indexOf('--permission-mode') + 1], 'default', 'a dream is not in plan mode, which moves Haiku to Sonnet');
  eq(dream.filter((item, index) => item !== 'plan' && item !== 'default'), observer.filter(item => item !== 'plan' && item !== 'default'), 'nothing else differs');
  eq([dream[dream.indexOf('--tools') + 1], dream[dream.indexOf('--mcp-config') + 1]], ['', '{"mcpServers":{}}'], 'still no tools and no MCP servers');
}

// ── 6. Sharing dreams with the owner's other local members ──────────────
{
  const root = await mkdtemp(join(tmpdir(), 'squad-dream-share-'));
  try {
    const teamStore = createTeamStore({ stateDir: root });
    const people = [{ id: 'eva', name: 'Eva', harness: { id: 'claude' } }, { id: 'noah', name: 'Noah', harness: { id: 'codex' } }, { id: 'away', name: 'Away' }];
    let dreams, answer = {}, failShare = false, seen;
    const library = createMemoryService({ stateDir: root, rootDir: root, agentsDir: join(root, 'agents'), members: async () => people, teamStore, vectorClient: { request: async () => { throw new Error('none'); }, close() {} },
      notes: () => dreams.noteRecords(), sharesDreams: async id => { if (failShare) throw new Error('unreadable'); return dreams.shares(id); }, localMember: async id => id !== 'away' });
    const runs = [];
    dreams = createDreams({ stateDir: root, library, teamStore, runs: () => runs, member: async id => people.find(item => item.id === id), review: async input => { seen = input; return JSON.stringify(answer); }, now: () => Date.parse('2026-12-01T09:00:00Z') });
    const say = (agentId, text, minute) => runs.push({ id: `${agentId}${minute}`, agentId, kind: 'chat', person: true, status: 'completed', startedAt: new Date(Date.parse('2026-12-01T08:00:00Z') + minute * MIN).toISOString(), typed: text });
    const eva = { memberId: 'eva', ownerTurn: true }, noah = { memberId: 'noah', ownerTurn: true }, away = { memberId: 'away', ownerTurn: true };
    const secretPlan = await library.remember({ text: 'Private: my review is on Monday.', scope: 'me' }, eva);
    say('eva', 'Exports go to the archive bucket. I’m vegan. The trip is on 2 November 2026. Deploys need two reviewers.', 1);
    answer = { add: [{ text: 'Exports go to the archive bucket.' }, { text: 'I’m vegan.' }, { text: 'The trip is on 2 November 2026.' }], note: [{ topic: 'Deploys', text: 'Deploys need two reviewers.' }] };
    await dreams.dream('eva', 'idle');
    const texts = async (actor, query = '') => (await library.list({ actor, query })).records.map(item => item.text).sort();
    const find = async (actor, text) => (await library.list({ actor })).records.find(item => item.text === text);

    eq(await dreams.shares('eva'), true, 'sharing is on unless switched off');
    eq(await texts(noah), ['Deploys need two reviewers.', 'Exports go to the archive bucket.', 'I’m vegan.', 'The trip is on 2 November 2026.'].sort(), 'another local member reads the lines Eva’s dream added, and the note line it wrote');
    ok(!(await texts(noah)).includes(secretPlan.text), 'never a line the dream did not add');
    eq(await texts(noah, 'private review'), [], 'nor can a search find it');
    eq(await texts(away), [], 'a member that runs on another computer reads none');
    const line = await find(noah, 'I’m vegan.');
    eq(line.sourceLabel, 'Shared from Eva’s dreams', 'attributed to the dreamer');
    eq((await library.get(line.id, noah)).text, 'I’m vegan.', 'and readable by id');
    for (const [name, attempt] of [['update', () => library.update(line.id, 'I eat everything.', noah)], ['forget', () => library.forget(line.id, noah)], ['curate', () => library.curate(line.id, { title: 'x' }, noah)], ['share on', () => library.share(line.id, 'away', noah)]]) { await assert.rejects(attempt(), undefined, name); checks++; }
    eq((await find(eva, 'I’m vegan.')).sourceLabel, 'Squad MCP', 'the dreamer’s own view is unchanged');
    eq((await library.list({})).records.filter(item => item.text === 'Deploys need two reviewers.').length, 1, 'the person’s library shows a note once');

    await library.curate(line.id, { title: 'Surgery prep', tags: ['hospital'] });
    ok(!JSON.stringify(await library.get(line.id, noah)).match(/Surgery|hospital/), 'a title or tag added to a shared line is not shared');
    eq(await texts(noah, 'hospital'), [], 'nor searchable by readers');
    // Through the same MCP tools, and never in another member's prompt by itself.
    const team = createTeamService({ stateDir: root, rootDir: process.cwd(), bridgeUrl: 'http://127.0.0.1:1', members: async () => people, memoryLibrary: () => library, dreams: () => dreams, emit: () => {} });
    const work = await team.openWork({ memberId: 'noah', runId: 'r', ownerTurn: true });
    const mcp = async (name, args) => (await team.dispatch(work.mcpServer.env.AUTOHAND_SQUAD_TEAM_TOKEN, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }));
    ok((await mcp('squad_search_memory', { query: 'vegan' })).structuredContent.memories.some(item => item.source === 'Shared from Eva’s dreams'), 'squad_search_memory finds it, attributed');
    eq((await mcp('squad_read_memory', { id: line.id })).structuredContent.text, 'I’m vegan.', 'squad_read_memory reads it');
    ok((await mcp('squad_forget', { id: line.id })).isError && (await mcp('squad_update_memory', { id: line.id, text: 'No longer.' })).isError, 'and the writing tools refuse it');
    ok(!work.instructions.includes('vegan'), 'it is not put in the other member’s prompt');
    eq((await mcp('squad_dream_log', {})).structuredContent.runs.length, 0, 'the dream record and its refused list are the member’s own');

    // Only in a turn the owner started in the app on this computer. Anything
    // else, or an unknown start, reads none, by search or by id.
    for (const actor of [{ memberId: 'noah' }, { memberId: 'noah', ownerTurn: false }, { memberId: 'noah', ownerTurn: 'true' }]) {
      eq(await texts(actor), [], 'no shared line in a turn not known to be the owner’s');
      await assert.rejects(library.get(line.id, actor), /not available/); checks++;
    }
    ok((await texts({ memberId: 'eva' })).length > 0, 'the dreamer’s own memory does not depend on who started the turn');
    const outside = await team.openWork({ memberId: 'noah', runId: 'r2' });
    const outsideCall = async (name, args) => team.dispatch(outside.mcpServer.env.AUTOHAND_SQUAD_TEAM_TOKEN, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    for (const [name, args] of [['squad_search_memory', { query: 'vegan' }], ['squad_recall', {}], ['squad_memory_graph', {}]]) ok(!JSON.stringify(await outsideCall(name, args)).includes('vegan'), `${name} gives an outside turn no shared line`);
    ok((await outsideCall('squad_read_memory', { id: line.id })).isError, 'squad_read_memory refuses it');
    // One credential serves a member's turns in sequence. An outside turn
    // still running must not gain by the owner starting one.
    const overlap = await team.openWork({ memberId: 'noah', runId: 'r3', ownerTurn: true });
    ok(!JSON.stringify(await outsideCall('squad_recall', {})).includes('vegan'), 'an owner turn opened over an unfinished outside one reads none');
    team.finishWork('r3');
    await team.openWork({ memberId: 'noah', runId: 'r4', ownerTurn: true });
    ok(JSON.stringify(await outsideCall('squad_recall', {})).includes('vegan'), 'the next owner turn reads again');
    await team.openWork({ memberId: 'noah', runId: 'r5' });
    ok(!JSON.stringify(await outsideCall('squad_recall', {})).includes('vegan'), 'and an outside turn after it does not');
    await team.openWork({ memberId: 'noah', runId: 'r6', prepareOnly: true });

    // No echo: what Noah reads is not the person's words to Noah.
    say('noah', 'Please book the room.', 2);
    answer = { add: [{ text: 'I’m vegan.' }, { text: 'Exports go to the archive bucket.' }] };
    const echo = await dreams.dream('noah', 'idle');
    ok(!seen.prompt.includes('vegan') && !JSON.stringify(seen.envelope).includes('vegan'), 'a dream is not shown other members’ shared lines');
    eq([echo.added.length, echo.rejected.map(item => item.reason)], [0, ['not the person\'s own words', 'not the person\'s own words']], 'and cannot save them as the person’s words');

    // Re-tensing, moving and removing follow the original.
    const ids = Object.fromEntries((await teamStore.memoryFor('eva')).map(entry => [entry.text, entry.id]));
    say('eva', 'Forget the archive bucket. I am not vegan any more. Exports go to the archive bucket no longer.', 3);
    answer = { pastTense: [{ id: ids['The trip is on 2 November 2026.'], text: 'The trip was on 2 November 2026.' }], remove: [{ id: ids['Exports go to the archive bucket.'], because: 'Forget the archive bucket' }], move: [{ id: ids['I’m vegan.'], topic: 'Food' }, { id: secretPlan.id, topic: 'Food' }] };
    await dreams.dream('eva', 'idle');
    const after = await texts(noah);
    ok(after.includes('The trip was on 2 November 2026.') && !after.includes('The trip is on 2 November 2026.'), 'a re-tensed line changes for readers');
    ok(!after.includes('Exports go to the archive bucket.'), 'a removed line is gone for readers');
    ok(after.includes('I’m vegan.'), 'a moved dream line stays readable, in its note');
    ok(!after.some(text => text.includes('Private:')), 'a private line moved into the same note stays private');
    eq(await texts(noah, 'Private Monday'), [], 'and cannot be found through the shared part of that note');
    ok((await library.list({ actor: eva, query: 'Private Monday' })).records.length > 0, 'while Eva still reads all of it');
    await library.update(ids['The trip is on 2 November 2026.'], 'The trip was for my surgery.');
    ok(!(await texts(noah)).some(text => text.includes('surgery')), 'a line the person rewrites is theirs, and no longer shared');

    // Off withdraws at once, by id as well; per member, or for the squad; unreadable settings share nothing.
    const held = (await library.list({ actor: noah })).records[0];
    await dreams.setShare('eva', false);
    eq(await texts(noah), [], 'switching off withdraws what was already shared');
    await assert.rejects(library.get(held.id, noah), /not available/); checks++;
    ok((await texts(eva)).length > 0, 'and leaves the dreamer’s own memory alone');
    await dreams.setShare('eva', null);
    ok((await texts(noah)).length > 0, 'following the squad default shares again');
    await library.updateSettings({ shareDreams: false });
    eq([await dreams.shares('eva'), await texts(noah)], [false, []], 'the squad default off withdraws everyone’s');
    await dreams.setShare('eva', true);
    ok((await texts(noah)).length > 0, 'a member’s own choice wins');
    failShare = true; eq(await texts(noah), [], 'when the choice cannot be read, nothing is shared'); failShare = false;
    people.splice(0, 1, { ...people[0], removed: true });
    eq(await texts(noah), [], 'a removed member’s lines are withdrawn');
    people.splice(0, 1, { ...people[0], removed: false });

    // The ways out of this computer read the store by scope, where sharing changes nothing.
    const saved = (await teamStore.read()).memory;
    eq(saved.filter(entry => entry.scope === 'team').length, 0, 'cloud sync sends team lines; sharing makes none');
    ok(saved.every(entry => entry.scope === 'member' && entry.memberId === 'eva'), 'every shared line is still Eva’s private line');
    const backup = await collectMemories({ members: async () => [people[1]], teamStore: { read: async () => ({ memory: saved.filter(entry => entry.scope === 'member' && entry.memberId === 'noah') }) }, settings: { team: true }, agentsDir: root });
    eq(backup.records.length, 0, 'a backup of the reader holds none of it');
    eq((await teamStore.memoryFor('noah')).length, 0, 'nor does the memory put in the reader’s prompt');
  } finally { await rm(root, { recursive: true, force: true }); }
}

// ── 7. Which turns are the owner's ──────────────────────────────────────
{
  const browser = { headers: { origin: 'http://127.0.0.1:19821' } };
  const marked = (payload = {}, { req = browser, remote = false, person = true } = {}) => markOwnerTurn({ prompt: 'hi', ...payload }, { req, remote, person })[OWNER_TURN] === true;
  ok(marked(), 'a message typed in the app on this computer');
  ok(!marked({}, { req: { headers: {} } }), 'not a request that is not from the app: a script, an MCP client, another process');
  ok(!marked({}, { req: { headers: { origin: 'https://evil.example' } } }), 'not another site');
  ok(!marked({}, { req: { headers: { origin: 'null' } } }), 'not an opaque origin');
  ok(!marked({}, { req: { headers: { ...browser.headers, authorization: 'Bearer x' } } }), 'not a token from another computer');
  ok(!marked({}, { remote: true }), 'not another computer or a team member’s');
  ok(!marked({}, { person: false }), 'not a goal, automation, observer, draft or channel turn');
  for (const payload of [{ source: 'telegram' }, { teamMessage: { fromId: 'x' } }, { _teamDepth: 1 }, { channel: { id: 'c' } }, { channelId: 'c' }, { ephemeralSession: true }, { collaboration: {} }]) ok(!marked(payload), `not ${Object.keys(payload)[0]}`);
  eq(markOwnerTurn({ [OWNER_TURN]: true }, { req: { headers: {} }, person: true })[OWNER_TURN], undefined, 'an earlier mark does not survive');
  const payload = markOwnerTurn({ prompt: 'hi' }, { req: browser, person: true });
  eq({ ...payload, x: 1 }[OWNER_TURN], true, 'it follows the turn inside the bridge');
  eq(JSON.parse(JSON.stringify(payload))[OWNER_TURN], undefined, 'and cannot arrive in a request, or come back out of a saved queue');
  eq(JSON.parse('{"OWNER_TURN":true,"ownerTurn":true,"_ownerTurn":true}')[OWNER_TURN], undefined);
}

// ── 8. Backup and restore ───────────────────────────────────────────────
{
  const serviceRoot = await mkdtemp(join(tmpdir(), 'squad-dream-backup-'));
  const issuer = 'https://identity.example.test', actor = { issuer, id: 'alice' }, owner = { kind: 'user', issuer, id: 'alice' };
  const put = async (path, value) => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, JSON.stringify(value)); };
  const load = async path => JSON.parse(await readFile(path, 'utf8'));
  const sha = () => { const hash = createHash('sha256'); return { write: chunk => hash.update(chunk), finish: () => hash.digest('hex') }; };
  try {
    const source = await ensureDataset(serviceRoot, ownerKey(owner));
    const context = { owner, actor, canWrite: true, serviceRoot, ...source };
    const at = '2026-12-01T00:00:00.000Z', member = id => ({ agent: { id, name: id === 'eva' ? 'Eva' : 'Noah', role: 'QA', harness: { id: 'claude' }, memory: [], profileFiles: [] }, profile: '' });
    await put(join(source.dataRoot, 'channels.json'), { version: 1, channels: [], threads: [], messages: [], agentChannelAccess: { eva: member('eva'), noah: member('noah') } });
    await put(join(source.dataRoot, 'team.json'), { version: 1, deliveries: [], memory: [
      { id: 'tm_a', scope: 'member', memberId: 'eva', text: 'I’m vegan.', authorId: 'eva', authorName: 'Eva', source: 'member', dream: true, createdAt: at },
      { id: 'tm_b', scope: 'member', memberId: 'eva', text: 'The trip was on 2 November 2026.', authorId: '', authorName: 'You', source: 'person', editedBy: { memberId: 'eva', name: 'Eva', via: 'dream', at }, createdAt: at },
      { id: 'tm_c', scope: 'member', memberId: 'eva', text: 'A private line.', authorId: 'eva', authorName: 'Eva', source: 'member', createdAt: at }] });
    const record = { version: 1, settings: { mode: 'turn', idleMinutes: 40 }, share: null, checkpoint: at, notes: { Food: [{ text: 'Sam is allergic to peanuts', at, dream: true }, { text: 'Private: the clinic is on Monday.', at }] }, runs: [{ id: 'd', status: 'tidied', rejected: [{ text: 'refused words' }] }], failures: { count: 2 } };
    await put(join(source.dataRoot, 'memory', 'dreams', 'eva.json'), record);
    await put(join(source.dataRoot, 'memory', 'library.json'), { version: 1, settings: { team: true, members: true, dreaming: { mode: 'idle', idleMinutes: 30 }, shareDreams: false }, groups: [], metadata: {}, links: [] });
    const backup = async options => { const snapshot = await new OwnedAgentRepository(context).snapshot(options); let text = ''; for await (const chunk of streamBackup(snapshot.manifest, 'json', snapshot.readFile, { createDigest: sha })) text += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString(); return { document: await parseBackup(text, 'json'), text }; };
    const restore = async document => {
      const staged = await stageDataset(serviceRoot, ownerKey(owner));
      const plan = planRestore(document, { owner, staged });
      await materializeRestore(plan, { serviceRoot, assertCurrent() {} });
      const id = [...plan.memberIds].find(([old]) => old === 'eva')?.[1];
      return { id, dream: await load(join(staged.dataRoot, 'memory', 'dreams', `${id}.json`)).catch(() => null), team: await load(join(staged.dataRoot, 'team.json')), library: await load(join(staged.dataRoot, 'memory', 'library.json')), channels: await load(join(staged.dataRoot, 'channels.json')) };
    };

    const whole = await backup(), restored = await restore(whole.document);
    ok(restored.id && restored.id !== 'eva', 'the member has a new id in the restored data');
    eq(restored.dream.notes, record.notes, 'a backup and restore keep the notes, line by line, with what was shared and what was not');
    eq([restored.dream.checkpoint, restored.dream.settings, restored.dream.share], [at, record.settings, null], 'and the checkpoint, the member’s setting and its sharing choice');
    eq([restored.library.settings.shareDreams, restored.library.settings.dreaming], [false, { mode: 'idle', idleMinutes: 30 }], 'and the squad defaults: sharing that was off stays off');
    const line = text => restored.team.memory.find(entry => entry.text === text);
    eq([line('I’m vegan.').dream, line('A private line.').dream], [true, undefined], 'dream lines stay dream lines, private lines stay private');
    eq([line('The trip was on 2 November 2026.').editedBy?.via, line('The trip was on 2 November 2026.').editedBy?.memberId], ['dream', restored.id], 'an edited line still says so, under the new id');
    const agent = Object.values(restored.channels.agentChannelAccess).find(access => access.agent.name === 'Eva').agent;
    ok(!JSON.stringify(agent.memory || []).includes('clinic'), 'notes do not spill into the profile’s memory');

    // A member's own backup: its notes only, and off stays off without the squad default beside it.
    const own = await backup({ agentIds: ['eva'] }), alone = await restore(own.document);
    eq([alone.dream.notes, alone.dream.share], [record.notes, false], 'a member’s own backup keeps its notes; following a default of off becomes its own off');
    const other = await backup({ agentIds: ['noah'] });
    ok(!/peanuts|clinic|vegan/.test(other.text), 'another member’s backup holds none of it');
    await put(join(source.dataRoot, 'memory', 'library.json'), { version: 1, settings: {}, groups: [], metadata: {}, links: [] });
    eq((await restore((await backup({ agentIds: ['eva'] })).document)).dream.share, null, 'following a default of on stays following');

    // Before this feature, and when the record is damaged or tampered with.
    const old = structuredClone(whole.document);
    for (const item of old.agents) delete item.extensions['ai.autohand.squad'].dreams;
    eq((await restore(old)).dream, null, 'a backup from before Dreaming restores with no dream record');
    const bad = structuredClone(whole.document);
    bad.agents.find(item => item.id === 'eva').extensions['ai.autohand.squad'].dreams = { settings: { mode: 'sometimes', idleMinutes: 1e9 }, share: 'yes', checkpoint: 'soon', notes: { '../../x': [{ text: 'kept line', at: 'never', dream: 'true' }, { text: '' }, 'junk', { text: 'x'.repeat(5000) }, { text: 'password: hunter2hunter2' }], Empty: [] }, extra: true };
    const repaired = (await restore(bad)).dream;
    eq([repaired.notes, repaired.share, repaired.checkpoint, repaired.settings.mode], [{ x: [{ text: 'kept line', at: '' }] }, false, '', 'idle'], 'bad values are dropped; an unreadable sharing choice restores as off, and a line is shared only by a true flag');
    ok(!JSON.stringify(repaired).includes('extra'));
    await rm(join(source.dataRoot, 'memory', 'dreams'), { recursive: true });
    eq((await restore((await backup()).document)).dream, null, 'a member that never dreamt has no record to restore');
  } finally { await rm(serviceRoot, { recursive: true, force: true }); }
}

// ── 9. Where a dream's words come from ──────────────────────────────────
// server.mjs starts a bridge when imported, so its own functions are taken
// from its source and run with stand-ins; nothing else of a turn is real.
{
  const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const take = name => { const start = source.search(new RegExp(`^(async )?function ${name}\\(`, 'm')); assert.ok(start >= 0, `server.mjs has ${name}`); return source.slice(start, source.indexOf('\n}', start) + 2); };
  const { teamMessagePrompt } = await import('../server/team/service.mjs');
  const { historyRecord, runFromRecord } = await import('../server/runs/history.mjs');
  const { QueueStore } = await import('../server/queues/store.mjs');
  const ownerTurn = await import('../server/memory/owner-turn.mjs');
  const saved = new Map(); let sent;
  const stand = { agentTelemetry: { start() {} }, attachmentReferences: (await import('../src/lib/attachments.js')).attachmentReferences, assertTaskNotDeleted() {}, ownerTaskId: () => '', harnessAssignmentFromAgent: () => ({ id: 'claude' }), isExternalHarness: () => true, runLogsDir: '/fixture', join, retryLaunch: () => null, runs: saved, runHistory: { persist() {} }, OWNER_TURN, typedByOwner: ownerTurn.typedByOwner,
    readChannelsState: async () => ({ agentChannelAccess: { eva: { agent: { id: 'eva', name: 'Eva', workspace: '/fixture' } } } }), memberAvailability: { assertCanWork: async () => {} }, normalizeAgentProjects: () => [], mutateChannelsState: async () => {}, teamMessagePrompt, emitBridgeEvent() {}, chatOnce: async payload => { sent = payload; return { reply: 'ok' }; } };
  const api = new Function(...Object.keys(stand), `${['beginChatRun', 'boundedPasted', 'isPersonTurn', 'answersTeammate', 'channelContextFromPayload', 'normalizeChannelVisibility', 'normalizeChannelMemberIds', 'deliverTeamMessage'].map(take).join('\n')}\nreturn { beginChatRun, deliverTeamMessage, isPersonTurn };`)(...Object.values(stand));
  let n = 0;
  const record = payload => ({ ...api.beginChatRun(payload, `run-${n += 1}`, Date.parse('2026-12-02T00:00:00Z') + n * MIN), status: 'completed', finishedAt: '2026-12-02T01:00:00Z' });
  const dir = await mkdtemp(join(tmpdir(), 'squad-dream-origin-'));
  try {
    const teamStore = createTeamStore({ stateDir: dir });
    const library = createMemoryService({ stateDir: dir, rootDir: dir, agentsDir: join(dir, 'a'), members: async () => [{ id: 'eva', name: 'Eva' }], teamStore, vectorClient: { request: async () => { throw new Error('none'); }, close() {} } });
    const reads = async run => {
      let prompt = '';
      const dreams = createDreams({ stateDir: await mkdtemp(join(dir, 's-')), library, teamStore, runs: () => [run], member: async () => ({ id: 'eva', name: 'Eva', harness: { id: 'claude' } }), review: async input => { prompt = input.prompt; return '{}'; } });
      await dreams.dream('eva', 'manual'); return prompt;
    };
    const app = { headers: { origin: 'http://127.0.0.1:19821' } };
    const fromApp = payload => markOwnerTurn(payload, { req: app, person: api.isPersonTurn(payload) });
    const typed = { agentId: 'eva', requestId: 'chat-1', prompt: 'briefing SECRETWORD', personPrompt: 'Deploys need two reviewers.', personTyped: 'Deploys need two reviewers.' };
    ok((await reads(record(fromApp(typed)))).includes('Deploys need two reviewers.'), 'a message typed in the app is read');
    ok(!(await reads(record(fromApp(typed)))).includes('SECRETWORD'), 'without the briefing the app added to it');

    ok((await reads(record(fromApp({ ...typed, channel: { id: 'g' } })))).includes('Deploys need two reviewers.'), 'a message the owner posted to a group is read (ADR-0368)');
    eq(fromApp({ ...typed, channel: { id: 'g' } })[OWNER_TURN], undefined, 'and is not an owner’s one-to-one turn');
    // Every wrong source. WORD is another member's, or nobody's, and must never reach a dream.
    await api.deliverTeamMessage({ from: { id: 'noah', name: 'Noah', role: 'Dev' }, to: { id: 'eva', name: 'Eva' }, message: 'WORD the clinic called.', depth: 1, deliveryId: 'td_1' });
    eq((await reads(record(sent))), '', 'a teammate’s message');
    await api.deliverTeamMessage({ from: { id: 'noah', name: 'Noah', role: 'Dev' }, to: { id: 'eva', name: 'Eva' }, message: 'WORD from the board channel.', depth: 1, deliveryId: 'td_2', channel: { channelId: 'private', threadId: 't', parentMessageId: 'm' } });
    eq((await reads(record(sent))), '', 'a teammate’s message from a private channel’s thread');
    const queues = new QueueStore({ squadStateDir: await mkdtemp(join(dir, 'q-')) }); await queues.ready;
    const queued = async body => { const item = await queues.enqueue({ agentId: 'eva', ...body }); const held = await queues.get(item.id); return { ...held.launch, agentId: 'eva', requestId: `queue-${held.id}`, mode: 'prompt', prompt: held.text }; };
    eq(await reads(record(await queued({ workTaskId: 'task-1', _teamDepth: 1, teamMessage: { ancestorIds: ['noah'] }, text: 'Task from Noah: WORD review the payroll file' }))), '', 'a task a teammate assigned');
    eq(await reads(record(await queued({ text: teamMessagePrompt({ id: 'noah', name: 'Noah' }, 'WORD in the queue') }))), '', 'a teammate’s words in a queue item');
    eq(await reads(record(await queued({ text: 'WORD', personPrompt: 'WORD', personTyped: 'WORD', typed: 'WORD', person: true }))), '', 'a queue item that claims to be typed');
    for (const [name, payload] of [['a script or MCP client that claims to be typed', markOwnerTurn({ ...typed, personTyped: 'WORD', typed: 'WORD' }, { req: { headers: {} }, person: true })],
      ['Telegram', { agentId: 'eva', requestId: 'remote-1', prompt: 'WORD', source: 'telegram' }],
      ['a relay between two members in a group', fromApp({ ...typed, personTyped: '', prompt: 'WORD', channel: { id: 'g' } })], ['a script posting to a group', markOwnerTurn({ ...typed, personTyped: 'WORD', channel: { id: 'g' } }, { req: { headers: {} }, person: false })], ['an automation in a group', fromApp({ ...typed, personTyped: 'WORD', requestId: 'routine-2', channel: { id: 'g' } })], ['a handoff', fromApp({ ...typed, personTyped: 'WORD', collaboration: { role: 'receiver' } })], ['an automation', fromApp({ ...typed, personTyped: 'WORD', requestId: 'routine-1' })],
      ['a prompt the app sent that nobody typed: a recipe, an Ask button', fromApp({ agentId: 'eva', requestId: 'chat-2', prompt: 'WORD', personPrompt: 'WORD' })]]) eq(await reads(record(payload)), '', name);

    // The app's own follow-up queue, through the real route, store and
    // dispatcher: a message sent while the member was busy keeps its typed words.
    const route = await import('../server/routes/queues.route.mjs');
    const queueDir = await mkdtemp(join(dir, 'route-')); let busy = true; const ran = [], listed = [];
    await route.init({ squadStateDir: queueDir, isMemberBusy: async () => busy, executeTurn: async payload => { ran.push(payload); return { reply: 'ok' }; }, emit() {}, events: new EventEmitter() });
    const ctx = { emit() {}, readBody: async req => structuredClone(req.body), json: (res, status, value) => { res.status = status; res.value = value; }, ownerTurnPayload: (req, payload) => markOwnerTurn(payload, { req, remote: req.remote === true, person: api.isPersonTurn(payload) }) };
    const call = async (path, method, body, req = app) => { const res = {}; await route.handle({ method, body, ...req }, res, new URL(path, 'http://x'), ctx); if (!res.value?.success) throw new Error(res.value?.error); return res.value.data; };
    const followUp = async (text, body = {}, req = app) => { const item = await call('/api/queues/eva/items', 'POST', { requestId: 'chat-9', text: `expanded ${text}`, personTyped: text, ...body }, req); listed.push(item); return item; };
    const drain = async count => { busy = false; route.taskQueue().dispatcher.schedule(); for (let i = 0; i < 200 && ran.length < count; i += 1) await new Promise(done => setTimeout(done, 10)); busy = true; eq(ran.length, count, 'the queue ran'); return record(ran.at(-1)); };
    await followUp('Ship notes go out on Mondays.', { personPasted: ['Mondays'] });
    const one = await drain(1);
    eq([one.typed, one.personPasted], ['Ship notes go out on Mondays.', ['Mondays']], 'a follow-up typed in the app carries its typed and pasted words to the turn');
    const oneRead = await reads(one); ok(oneRead.includes('Ship notes go out on') && !oneRead.includes('Mondays') && !oneRead.includes('expanded'), 'and a dream reads them, without what was pasted or expanded');
    eq(ran[0][OWNER_TURN], undefined, 'a queued turn still does not read shared dream lines');
    const forged = { typed: 'WORD', pasted: [], personTyped: 'WORD', personPrompt: 'WORD', OWNER_TURN: true, launch: { typed: 'WORD', personTyped: 'WORD' }, 'Symbol(owner turn)': true };
    let k = 1;
    for (const [name, body, req] of [['a script', forged, { headers: {} }], ['another computer’s token', forged, { headers: { ...app.headers, authorization: 'Bearer x' } }], ['another computer', forged, { ...app, remote: true }], ['another site', forged, { headers: { origin: 'https://evil.example' } }],
      ['a teammate delivery claimed from the app', { ...forged, teamMessage: { fromId: 'noah' } }, app], ['a Telegram source claimed from the app', { ...forged, source: 'telegram' }, app], ['an app queue item with no typed words', { ...forged, personTyped: undefined }, app]]) {
      await followUp('WORD', body, req); k += 1;
      eq(await reads(await drain(k)), '', `a queue body from ${name}`);
    }
    const edited = await followUp('My own words.'); await call(`/api/queues/items/${edited.id}/update`, 'POST', { text: 'WORD edited', personTyped: 'WORD' }, { headers: {} }); k += 1;
    eq(await reads(await drain(k)), '', 'a queued message somebody edited is no longer the typed one');
    const admitted = await route.admitChat(fromApp({ ...typed, prompt: 'briefing x' })); ok(admitted.item, 'a message the bridge itself queued because the member was busy');
    k += 1; ok((await reads(await drain(k))).includes('Deploys need two reviewers.'), 'is read too');
    const scripted = await route.admitChat(markOwnerTurn({ ...typed, personTyped: 'WORD' }, { req: { headers: {} }, person: true })); ok(scripted.item); k += 1;
    eq(await reads(await drain(k)), '', 'unless a script sent it');
    ok(listed.every(item => !('typed' in item) && !('pasted' in item)), 'the stamp is not in what the API lists');
    // It survives a restart of the queue, and a damaged or hand-added value is not words.
    await followUp('Kept over a restart.'); await route.taskQueue().queue.writing;
    const again = new QueueStore({ squadStateDir: queueDir }); await again.ready;
    eq([...again.items.values()].at(-1).typed, 'Kept over a restart.');
    eq(ownerTurn.queuedWords({ typed: ['WORD'] }), {}, 'a damaged stamp is none');
    eq(ownerTurn.queuedWords({ typed: 'WORD', workTaskId: 't' }), {}, 'an assigned task never has one');
    eq(ownerTurn.queuedWords({ typed: 'WORD', launch: { teamMessage: {} } }), {}, 'nor a teammate’s message');

    // ── The paired phone (contract 0.18): words the phone typed, proven by
    // the phone host itself, never by anything in a request.
    {
      const { createServer } = await import('node:http');
      const { createMobileAdapter } = await import('../server/mobile/adapter.mjs');
      const seen = [];
      const stub = createServer(async (req, res) => {
        let raw = ''; for await (const chunk of req) raw += chunk;
        const url = new URL(req.url, 'http://x'), send = data => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ success: true, data })); };
        seen.push({ path: url.pathname, headers: req.headers, body: raw });
        if (url.pathname === '/api/ownership/context') return send({ state: 'ready', generation: 'g', storageKey: 'k', canWrite: true, actor: { id: 'a', issuer: 'i' }, owner: { id: 'o', issuer: 'i', kind: 'user' } });
        if (url.pathname === '/api/owned/members') return send({ members: [{ id: 'eva', name: 'Eva', role: 'QA' }] });
        if (url.pathname === '/api/channels') return send({ channels: [], agentChannelAccess: { eva: { agent: { id: 'eva', name: 'Eva', workspace: '/fixture/eva' } } } });
        if (['/api/runs', '/api/goals', '/api/remote/members'].includes(url.pathname)) return send([]);
        if (url.pathname.startsWith('/api/queues/')) { const out = {}; await route.handle({ method: req.method, headers: req.headers, body: JSON.parse(raw || '{}') }, out, url, { ...ctx, readBody: async r => r.body, json: (r, status, value) => { r.status = status; r.value = value; } }); res.writeHead(out.status, { 'content-type': 'application/json' }); return res.end(JSON.stringify(out.value)); }
        res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ success: false, error: 'not in this stub' }));
      });
      await new Promise(done => stub.listen(0, '127.0.0.1', done));
      const origin = `http://127.0.0.1:${stub.address().port}`;
      try {
        await drain(k += 1); // the item kept for the restart check above
        const phone = createMobileAdapter({ origin, computerID: 'c', version: 'test', enqueue: (memberId, payload) => route.enqueueFollowUp(memberId, payload, () => {}) });
        const device = { deviceID: '0b0c6a7e-6a3c-4c4e-9d7a-2f1b9c0a1e11' };
        const send = (parameters, requestID = randomUUID()) => phone.execute('message', { memberID: 'eva', ...parameters }, { ...device, requestID });
        const posts = () => seen.filter(call => call.path.startsWith('/api/queues/')).length;
        let before = posts();
        await send({ text: 'Standup moves to 9:30 from Monday. https://x.example', typed: { pasted: ['https://x.example'] } });
        eq(posts(), before, 'a typed phone message is queued inside the bridge, not over HTTP: nothing about it travels, and no request can stand in for it');
        const fromPhone = await drain(k += 1);
        ok((await reads(fromPhone)).includes('Standup moves to 9:30 from Monday.') && !(await reads(fromPhone)).includes('x.example'), 'a message typed on the paired phone teaches the dream, without what was pasted');
        eq(ran.at(-1)[OWNER_TURN], undefined, 'and does not make its turn one that reads shared dream lines');
        ok(![...route.taskQueue().queue.items.values()].some(item => JSON.stringify(item.launch || {}).includes('Standup')), 'nor is anything about it in the item’s launch, which becomes the turn');
        before = posts();
        await send({ text: 'WORD shared from another app' });
        eq(posts(), before, 'a shared message uses the same paired delivery queue');
        eq(await reads(await drain(k += 1)), '', 'and teaches nothing (older phone, forwarded or shared text)');
        await assert.rejects(phone.execute('message', { memberID: 'eva', text: 'x', typed: { pasted: [], extra: 1 } }, { ...device, requestID: randomUUID() }), /Unrecognized|unrecognized/); checks++;
        // A retry of the same receipt finds the item; it is not stamped twice.
        const retryID = randomUUID();
        const first = await send({ text: 'Retro is on Thursdays.', typed: { pasted: [] } }, retryID);
        const again = await send({ text: 'Retro is on Thursdays.', typed: { pasted: [] } }, retryID);
        eq(again.messageID, first.messageID, 'a retried receipt returns the same item');
        ok((await reads(await drain(k += 1))).includes('Retro is on Thursdays.'));
        // A request that gets in first with the phone's receipt id (it would have to know a fresh random id) cannot be stamped by the phone's call.
        const raceID = randomUUID(), receipt = `mobile_${device.deviceID}_${raceID}`;
        const raced = await call('/api/queues/eva/items', 'POST', { text: 'WORD racer', workspace: '/fixture/eva', clientRequestId: receipt }, { headers: {} });
        await assert.rejects(send({ text: 'Lunch is at noon.', typed: { pasted: [] } }, raceID), /different message/, 'different words under that receipt are refused'); checks++;
        eq(await reads(await drain(k += 1)), '', 'and the racing item teaches nothing');
        const sameID = randomUUID();
        await call('/api/queues/eva/items', 'POST', { text: 'WORD same words', workspace: '/fixture/eva', clientRequestId: `mobile_${device.deviceID}_${sameID}` }, { headers: {} });
        const late = await send({ text: 'WORD same words', typed: { pasted: [] } }, sameID);
        ok(late.messageID, 'the phone gets the item that was already there');
        eq(await reads(await drain(k += 1)), '', 'which still teaches nothing: the store returns the earlier item before any words are kept');
        // If the direct enqueue fails for any reason, the message still arrives, over HTTP, untyped, and it is said once.
        const warnings = [];
        for (const [name, enqueue] of [['queues not ready', async () => { throw Object.assign(new Error('Queues are not ready.'), { status: 503 }); }], ['another copy of the queue module', async () => { throw new Error('Cannot read properties of null'); }]]) {
          const fallback = createMobileAdapter({ origin, computerID: 'c', version: 'test', enqueue, log: message => warnings.push(message) });
          for (let n = 0; n < 2; n += 1) {
            before = posts();
            const result = await fallback.execute('message', { memberID: 'eva', text: `WORD fallback ${n}`, typed: { pasted: [] } }, { ...device, requestID: randomUUID() });
            ok(result.messageID, `${name}: the message is still queued`);
            eq(posts(), before + 1, `${name}: over HTTP, as before`);
            eq(await reads(await drain(k += 1)), '', `${name}: untyped, so it teaches nothing`);
          }
        }
        eq(warnings.length, 2, 'and the bridge says so once per adapter, not once per message');
        ok(warnings.every(message => /typed words/i.test(message) && !/WORD/.test(message)), 'without the message in the log');
        const listed2 = (await call('/api/queues/eva', 'GET')).items;
        ok(listed2.length && listed2.every(item => !('typed' in item) && !('pasted' in item)), 'listings never show the words');
        ok(!JSON.stringify(raced).includes('typed'));
        const snapshot = await phone.execute('snapshot', {}, { ...device, requestID: 'snap' }).catch(error => ({ error: error.message }));
        ok((snapshot.capabilities || []).includes('dream-words'), `the computer says it takes typed words (snapshot: ${JSON.stringify(snapshot).slice(0, 200)})`);
      } finally { await new Promise(done => stub.close(done)); }
    }

    route.taskQueue().dispatcher.close();

    // Saved runs: the words survive a restart, and a run with no origin is never read.
    const back = run => runFromRecord(JSON.parse(JSON.stringify(historyRecord({ logs: [], ...run }))));
    ok((await reads(back(record(fromApp(typed))))).includes('Deploys need two reviewers.'), 'typed words are still read after a restart');
    const { typed: _gone, ...without } = back(record(fromApp(typed)));
    eq(await reads(without), '', 'a saved run from before origins were kept, though it says person and personPrompt');
    eq(await reads(back(record(sent))), '', 'a teammate’s message after a restart');
    eq(await reads({ ...back(record(fromApp(typed))), channel: { id: 'g' } }), '', 'a run that turns out to belong to a channel');
    eq(await reads({ ...back(record(fromApp(typed))), agentId: 'noah' }), '', 'another member’s run');
    eq(await reads({ ...back(record(fromApp(typed))), typed: ['WORD'] }), '', 'a damaged origin');
  } finally { await rm(dir, { recursive: true, force: true }); }
}

console.log(`dreaming: ${checks} checks passed`);
