// Deterministic recognition, review limits and creation at the service boundary.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { historyRecord, runFromRecord, RUN_HISTORY_LIMIT } from '../server/runs/history.mjs';
import { DAY, repeatedWork, roleKey } from '../server/team/repeated-work.mjs';
import { createTeammateSuggestions } from '../server/team/teammate-suggestions.mjs';
import { decisionRows, workAttentionCount } from '../src/lib/work-attention.js';
import { teamToolPolicy } from '../src/lib/permission-policy.js';

let now = Date.parse('2026-12-15T00:00:00Z');
let next = 0;
const work = (typed, extra = {}) => ({
  id: 'work-' + ++next, agentId: 'chief', typed, person: true, kind: 'chat',
  status: 'completed', finishedAt: new Date(now).toISOString(), ...extra,
});
const history = (typed, n = 3) => Array.from({ length: n }, () => work(typed));
const detect = runs => repeatedWork(runs, new Set(['chief']), now);
const examples = [
  ['Review my code', 'Code reviewer'],
  ['Add tests for that fix', 'Test automation engineer'],
  ['Draft release notes', 'Release notes editor'],
  ['Diagnose the failing GitHub Actions pipeline', 'CI troubleshooter'],
  ['Update our README', 'Technical writer'],
  ['Summarize the meeting', 'Meeting notes coordinator'],
  ['Draft a support reply', 'Support reply specialist'],
  ['Research our competitors', 'Competitor researcher'],
  ['Prepare the weekly report', 'Reporting analyst'],
  ['Reconcile invoices', 'Invoice reconciler'],
  ['Traduza a página para inglês', 'Localization editor'],
];
for (const [task, title] of examples) {
  const [candidate] = detect(history(task));
  assert.equal(candidate?.role, title, task);
  assert.equal(roleKey('Senior ' + title), roleKey(title));
}
const task = 'Review PR 26, private material 67890';
const two = history(task, 2);
const older = new Date(now - DAY * 14).toISOString();
assert.deepEqual(detect([...two, two[0],
  work(task, { status: 'failed' }), work(task, { status: 'running' }), work(task, { kind: 'launch' }),
  work(task, { channel: { id: 'elsewhere' } }), work(task, { teamMessage: { fromId: 'someone' } }),
  work(task, { routineId: 'daily' }), work(task, { agentId: 'former' }), work(task, { person: false }),
  work(task, { finishedAt: older }), work(task, { finishedAt: new Date(now + DAY).toISOString() }),
  work('Do not review PR 2'), work('How do I review the diff?'), work('Check the discount code'),
  work('', { prompt: task, personPrompt: task, reply: task }),
  work('See ' + task, { personPasted: [task] }), work('```\n' + task + '\n```'),
  runFromRecord(historyRecord(work(task, { dryRun: true }))),
]), [], 'only distinct finished requests by the person count');
assert.equal(detect([...two, ...history(task, 2).map(row => ({ ...row, requestId: 'same' }))])[0].count, 3);

const dir = await mkdtemp(join(tmpdir(), 'squad-suggestions-'));
const events = [];
const runs = new Map();
const remember = rows => rows.forEach(row => runs.set(row.id, row));
const roster = [
  { id: 'chief', name: 'Alder', role: 'Coordinator' },
  { id: 'dev', name: 'Jen', role: 'Engineer' },
  { id: 'former', name: 'Bea', role: 'Technical writer', removed: true },
];
let current = true;
const open = () => createTeammateSuggestions({
  stateDir: dir, runs, members: async () => roster, clock: () => now,
  assertCurrent() { if (!current) throw Error('owner changed'); },
  emit(...args) { events.push(args); },
});
let service = open();
const saved = join(dir, 'teammate-suggestions.json');
const draft = { name: 'Pat', role: 'Documentation lead', description: 'Keep the guides up to date.', reason: 'Several changes needed guide updates.' };
const live = () => {};
const propose = (role, actor = 'chief') => service.propose(actor, { ...draft, role }, live);
const idle = () => assert.fail('creation was not authorized');
try {
  remember(history(task));
  const scans = await Promise.all([service.scan(), service.scan()]);
  assert.equal(scans[0].suggestions.length, 1);
  const [review] = scans[0].suggestions;
  assert.equal(review.name, 'Alder 2');
  assert.equal(scans[1].suggestions[0].id, review.id);
  assert.deepEqual(events, [['teammate.suggestions.changed', {}]], 'one content-free invalidation');
  assert.doesNotMatch(await readFile(saved, 'utf8'), /67890|private material|work-\d/);
  if (process.platform !== 'win32') assert.equal((await stat(saved)).mode & 0o777, 0o600);
  assert.equal((await propose('Principal PR reviewer')).status, 'already_considered');
  assert.equal((await propose('Coordinator')).status, 'covered');
  const rows = decisionRows({ teammateProposals: [{ id: review.id, title: review.role }] });
  assert.equal(rows[0].action, 'Review teammate');
  assert.equal(workAttentionCount({ teammateProposals: rows, replies: [{}] }), 2);
  assert.equal(teamToolPolicy({ workspaceOverrides: { '/project': { builtInPolicies: { squad_suggest_teammate: 'block' } } } }, 'squad_suggest_teammate', '/project'), 'block');

  await assert.rejects(service.propose('chief', draft, () => { throw Error('session ended'); }), /session ended/);
  await assert.rejects(propose('Translator', 'former'), /no longer available/);
  for (const changes of [{ workspace: '/secret' }, { memberId: 'dev' }, { reason: '' }, { role: 'x'.repeat(81) },
    { description: 'password=ExamplePasswordOnly' }, { instructions: 'carry on' }, { name: 'New member' }]) {
    await assert.rejects(service.propose('chief', { ...draft, ...changes }, live), { status: 400 });
  }
  const proposed = await service.propose('chief', draft, live);
  assert.equal(proposed.status, 'proposed');
  assert.equal((await propose('Editor')).status, 'deferred');
  assert.equal((await propose('Translator', 'dev')).status, 'proposed');
  remember(history('Draft a support reply'));
  assert.equal((await service.scan()).suggestions.length, 3);
  await service.setEnabled(false);
  service = open();
  assert.equal((await service.scan()).enabled, false);
  await assert.rejects(propose('Analyst'), { status: 403 });
  await assert.rejects(service.setEnabled('yes'), { status: 400 });
  await service.decide(proposed.id, 'dismiss', {}, idle);
  await assert.rejects(service.decide(proposed.id, 'accept', {}, idle), { status: 409 });
  assert.equal(JSON.parse(await readFile(saved, 'utf8')).items.find(item => item.id === proposed.id).reason, undefined);
  assert.equal((await service.scan()).suggestions.length, 2);
  await service.setEnabled(true);
  assert.equal((await propose('Staff technical writer')).status, 'already_considered');
  const profile = { name: 'Rosa', role: review.role, description: 'Check diffs.' };
  for (const changes of [{ name: 'jen' }, { role: 'Engineer' }, { permissions: {} }, { workspace: '/tmp' }, { request_id: 'unsafe' }]) {
    await assert.rejects(service.decide(review.id, 'accept', { ...profile, ...changes }, idle));
  }
  await assert.rejects(service.decide(review.id, 'accept', profile, () => { throw Error('storage full'); }), /storage full/);
  assert.ok((await service.snapshot()).suggestions.some(item => item.id === review.id));
  let creations = 0;
  const create = async input => {
    creations++;
    assert.deepEqual(input, { ...profile, request_id: 'suggestion-' + review.id });
    roster.push({ ...profile, id: 'saved' });
    return { id: 'saved' };
  };
  const decisions = await Promise.all([1, 2].map(() => service.decide(review.id, 'accept', profile, create)));
  assert.deepEqual(decisions.map(result => result.memberId), ['saved', 'saved']);
  assert.equal(creations, 1);
  assert.equal((await open().decide(review.id, 'accept', profile, idle)).memberId, 'saved');
  roster.push({ id: 'external', role: 'Customer support', name: 'Lara' });
  assert.deepEqual((await service.scan()).suggestions.map(item => item.role), ['Translator']);
  now += 14 * DAY;
  assert.deepEqual((await service.snapshot()).suggestions, [], 'unanswered agent draft expires');
  now += 16 * DAY;
  assert.equal((await propose('Technical writer')).status, 'proposed', 'dismissal expires at thirty days');
  roster[0].removed = true;
  assert.deepEqual((await service.snapshot()).suggestions, [], 'retired proposer');
  roster[0].removed = false;
  remember(history('Summarize the meeting'));
  const [meeting] = (await service.scan()).suggestions;
  assert.equal(meeting.role, 'Meeting notes coordinator');
  runs.clear();
  await assert.rejects(service.decide(meeting.id, 'accept', profile, idle), /no longer in recent history/);
  assert.deepEqual((await service.snapshot()).suggestions, []);
  remember(history('Summarize the meeting'));
  assert.equal((await service.scan()).suggestions.length, 1);
  remember(history('Good morning', RUN_HISTORY_LIMIT));
  assert.deepEqual((await service.scan()).suggestions, [], 'out-of-window evidence retires the draft');
  current = false;
  await assert.rejects(service.scan(), /owner changed/);
  await assert.rejects(service.setEnabled(false), /owner changed/);
} finally {
  await service.stop();
  await rm(dir, { recursive: true, force: true });
}
console.log('PASS: recurring work, local evidence, roster and session checks, limits, replay, cooldown, expiry and owner changes.');
