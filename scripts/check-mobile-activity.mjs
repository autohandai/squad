import assert from 'node:assert/strict';
import { createMemberActivity, stageOfTool, stepsOf, STAGES } from '../server/member-activity.mjs';
import { createSyncState } from '../server/mobile/sync.mjs';

// What a paired phone's lock screen is told about a member's turn (contract
// 0.19, ADR-0329): only what the turn's own stream said.

// 1. Stages come from the tool that started, from a fixed list of words.
assert.equal(stageOfTool('run_command', { command: 'npm test -- --watch=false' }), 'testing');
assert.equal(stageOfTool('mcp__shell__exec', { command: 'cargo test' }), 'testing');
assert.equal(stageOfTool('run_command', { command: 'git status' }), 'running');
assert.equal(stageOfTool('read_file', { path: 'README.md' }), 'reading');
assert.equal(stageOfTool('apply_patch'), 'editing');
assert.equal(stageOfTool('web_search'), 'searching');
assert.equal(stageOfTool('computer_click'), 'computer');
assert.equal(stageOfTool('TodoWrite'), 'planning');
assert.equal(stageOfTool('squad_assign_task'), 'delegating');
assert.equal(stageOfTool('something_else'), '', 'an unknown tool says nothing');
for (const tool of ['run_command', 'read_file', 'apply_patch', 'web_search', 'computer_click', 'TodoWrite', 'squad_assign_task']) assert.ok(STAGES.includes(stageOfTool(tool, { command: 'ls' })));

// 2. Step counts only from a reported checklist of two or more.
assert.equal(stepsOf([]), null);
assert.equal(stepsOf([{ status: 'in_progress' }]), null, 'one item is not progress');
assert.deepEqual(stepsOf([{ status: 'completed' }, { status: 'in_progress' }, { status: 'pending' }, { status: 'cancelled' }]), { stepsDone: 1, stepsTotal: 3 });

// 3. One turn, start to finish, as the phone that asked sees it and as another phone does.
{
  let clock = Date.parse('2026-12-04T10:00:00Z');
  const tracker = createMemberActivity({ now: () => clock });
  const seen = []; tracker.on(change => seen.push(`${change.state}/${change.stage}`));
  assert.equal(tracker.forPhone('mara', 'phone-a'), null, 'nothing before a turn');
  tracker.expect('mara', 'phone-a');
  const sent = [];
  const turn = tracker.begin('mara');
  const stream = turn.observe({ send: (event, data) => sent.push([event, data]) });
  assert.deepEqual(tracker.forPhone('mara', 'phone-a'), { id: tracker.forPhone('mara', 'phone-a').id, state: 'working', stage: 'thinking', startedAt: '2026-12-04T10:00:00.000Z', asked: true });
  assert.equal(tracker.forPhone('mara', 'phone-b').asked, false, 'another phone did not ask');
  assert.equal('stepsTotal' in tracker.forPhone('mara', 'phone-a'), false, 'no checklist, no step counts');
  stream.send('sdk', { type: 'tool_start', tool: { id: 't1', name: 'read_file', args: { path: 'a' } } });
  assert.equal(tracker.forPhone('mara', 'phone-a').stage, 'reading');
  stream.send('progress', { items: [{ id: '1', title: 'Secret plan step', status: 'completed' }, { id: '2', title: 'Run tests', status: 'in_progress' }, { id: '3', title: 'Ship', status: 'pending' }] });
  const mid = tracker.forPhone('mara', 'phone-a');
  assert.equal(mid.stepsDone, 1); assert.equal(mid.stepsTotal, 3);
  assert.ok(!JSON.stringify(mid).includes('Secret'), 'a step title never leaves the computer');
  stream.send('sdk', { type: 'tool_start', tool: { id: 't2', name: 'run_command', args: { command: 'bun test' } } });
  assert.equal(tracker.forPhone('mara', 'phone-a').stage, 'testing');
  stream.send('sdk', { type: 'permission_request', requestId: 'p1' });
  assert.equal(tracker.forPhone('mara', 'phone-a').state, 'waiting');
  stream.send('sdk', { type: 'tool_end', toolId: 't2', success: true });
  assert.equal(tracker.forPhone('mara', 'phone-a').state, 'working', 'the next thing the engine does ends the wait');
  // The same answer between changes: a refresh delta has nothing to send.
  const sync = createSyncState(), reply = () => ({ members: [{ id: 'mara', activity: tracker.forPhone('mara', 'phone-a') }] });
  const first = sync.reply({ deviceID: 'd', command: 'snapshot', parameters: {}, since: '', data: reply() });
  clock += 8000;
  assert.equal(sync.reply({ deviceID: 'd', command: 'snapshot', parameters: {}, since: first.sync.etag, data: reply() }).sync.unchanged, true, 'time passing alone changes nothing');
  stream.send('sdk', { type: 'message_delta', delta: 'All five pass.' });
  assert.equal(tracker.forPhone('mara', 'phone-a').stage, 'writing');
  stream.send('done', { reply: 'All five pass.' });
  const done = tracker.forPhone('mara', 'phone-a');
  assert.equal(done.state, 'done'); assert.equal(done.endedAt, '2026-12-04T10:00:08.000Z'); assert.equal(done.asked, true);
  turn.finish('failed');
  assert.equal(tracker.forPhone('mara', 'phone-a').state, 'done', 'a finished turn stays as it ended');
  assert.equal(sent.length, 7, 'every event still reaches the window');
  assert.deepEqual(seen, ['working/thinking', 'working/reading', 'working/reading', 'working/testing', 'waiting/testing', 'working/testing', 'working/writing', 'done/writing']);
  clock += 9 * 60_000; assert.equal(tracker.forPhone('mara', 'phone-a').state, 'done', 'the result is readable for ten minutes');
  clock += 2 * 60_000; assert.equal(tracker.forPhone('mara', 'phone-a'), null, 'then it is gone');
}

// 4. Failures, stops, quiet turns and overlapping turns.
{
  const tracker = createMemberActivity();
  const failed = tracker.begin('noah'); failed.observe({ send() {} }).send('error', { message: 'x' });
  assert.equal(tracker.forPhone('noah', 'p').state, 'failed');
  const stopped = tracker.begin('noah'); stopped.finish('stopped');
  assert.equal(tracker.forPhone('noah', 'p').state, 'stopped');
  tracker.begin('eva', { quiet: true });
  assert.equal(tracker.forPhone('eva', 'p'), null, 'an always-on agenda run is never on a lock screen');
  const first = tracker.begin('leo'), second = tracker.begin('leo');
  second.observe({ send() {} }).send('done', {});
  assert.equal(tracker.forPhone('leo', 'p').state, 'working', 'a second turn does not end the first');
  first.finish('done');
  assert.equal(tracker.forPhone('leo', 'p').state, 'done');
  // A failed turn shows no step counts: they would read as progress.
  const turn = tracker.begin('ana'), stream = turn.observe({ send() {} });
  stream.send('progress', { items: [{ status: 'completed' }, { status: 'pending' }] });
  stream.send('error', {});
  assert.equal('stepsDone' in tracker.forPhone('ana', 'p'), false);
  // A message waits for its turn: the phone's claim survives until one starts.
  tracker.expect('kai', 'phone-a');
  assert.equal(tracker.forPhone('kai', 'phone-a'), null);
  tracker.begin('kai');
  assert.equal(tracker.forPhone('kai', 'phone-a').asked, true);
}
console.log('check-mobile-activity: ok');
