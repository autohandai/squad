import assert from 'node:assert/strict';
import { createMemberActivity, stageOfTool, stepsOf, STAGES } from '../server/member-activity.mjs';
import { createSyncState } from '../server/mobile/sync.mjs';
import { activityRegistration, contentState, createActivityPush, memberKey, KEEP_SECONDS } from '../server/mobile/activity-push.mjs';
import { createHash } from 'node:crypto';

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

// 5. Live Activity pushes for a phone that is away (ADR-0329).
{
  assert.equal(memberKey('c1', 'mara'), createHash('sha256').update('c1/mara').digest('hex').slice(0, 32));
  assert.equal(memberKey('c1', 'mara'), 'b364f87f857bb46eae57d917073f1de0', 'the value squad-mobile LockScreenTests expects');
  const good = { purpose: 'activity-start', token: 'ab'.repeat(40), environment: 'production' };
  assert.ok(activityRegistration.safeParse(good).success);
  assert.ok(activityRegistration.safeParse({ purpose: `activity:${'a'.repeat(32)}`, token: null }).success);
  assert.equal(activityRegistration.safeParse({ ...good, purpose: 'alert' }).success, false);
  assert.equal(activityRegistration.safeParse({ ...good, name: 'Mara' }).success, false, 'nothing else may ride along');
  assert.deepEqual(contentState({ state: 'waiting', stage: 'testing', stepsDone: 2, stepsTotal: 5, startedAt: '2026-12-04T10:40:00.000Z' }),
    { phase: 'waiting', stage: 'testing', stepsDone: 2, stepsTotal: 5, startedAt: 1796380800 }, 'the literal squad-mobile decodes');

  let clock = Date.parse('2026-12-04T10:00:00Z');
  const pending = [];
  const timers = { set: (run, ms) => { const timer = { run, at: clock + ms, unref() {} }; pending.push(timer); return timer; }, clear: timer => { const index = pending.indexOf(timer); if (index >= 0) pending.splice(index, 1); } };
  const advance = async ms => { clock += ms; for (const timer of [...pending].filter(timer => timer.at <= clock)) { timers.clear(timer); timer.run(); } await new Promise(resolve => setImmediate(resolve)); };
  const tracker = createMemberActivity({ now: () => clock });
  const phones = [{ id: 'phone-a', lastSeenAt: new Date(clock - 60_000).toISOString() }, { id: 'phone-b', lastSeenAt: new Date(clock - 60_000).toISOString() }];
  const pushes = [], registered = [];
  let refuse = null;
  const pusher = createActivityPush({ computerID: 'c1', activity: tracker, devices: () => phones, now: () => clock, timers,
    relay: { register: async (deviceID, value) => { registered.push([deviceID, value.purpose, Boolean(value.token)]); },
      push: async (deviceID, request) => { if (refuse) throw Object.assign(Error('refused'), refuse); pushes.push({ deviceID, ...request }); } } });
  const key = memberKey('c1', 'mara');
  const settle = () => new Promise(resolve => setImmediate(resolve));

  // Nothing registered: nothing is pushed.
  tracker.expect('mara', 'phone-a');
  let turn = tracker.begin('mara'), stream = turn.observe({ send() {} });
  await settle(); assert.equal(pushes.length, 0);
  stream.send('done', {}); await settle(); assert.equal(pushes.length, 0);

  // Push-to-start: only for the phone that asked, only while it is away, once per turn.
  assert.deepEqual(await pusher.register('phone-a', { purpose: 'activity-start', token: 'cd'.repeat(40), environment: 'sandbox' }), { registered: true, delivery: 'relay' });
  await pusher.register('phone-b', { purpose: 'activity-start', token: 'ef'.repeat(40), environment: 'sandbox' });
  tracker.expect('mara', 'phone-a');
  turn = tracker.begin('mara'); stream = turn.observe({ send() {} }); await settle();
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].deviceID, 'phone-a'); assert.equal(pushes[0].event, 'start'); assert.equal(pushes[0].key, key); assert.equal(pushes[0].priority, 10);
  assert.deepEqual(pushes[0].state, { phase: 'working', stage: 'thinking', startedAt: Math.floor(clock / 1000) });
  assert.equal(pushes[0].staleAt, Math.floor(clock / 1000) + 300);
  const wire = JSON.stringify(pushes[0]);
  assert.ok(!wire.includes('mara') && !wire.includes('Mara'), 'neither the member id nor a name is in the request');
  stream.send('sdk', { type: 'tool_start', tool: { name: 'read_file' } }); await settle();
  assert.equal(pushes.length, 1, 'no update token yet: nothing to update, and no second start');

  // The phone reports the new activity's own token: it is brought up to date, then follows the turn.
  await pusher.register('phone-a', { purpose: `activity:${key}`, token: 'aa'.repeat(60), environment: 'sandbox' }); await settle();
  assert.equal(pushes.length, 2); assert.equal(pushes[1].event, 'update'); assert.equal(pushes[1].state.stage, 'reading');
  // Steps and stages inside 15 s wait and go as one, with the latest counts.
  stream.send('progress', { items: [{ status: 'completed' }, { status: 'in_progress' }, { status: 'pending' }] });
  stream.send('sdk', { type: 'tool_start', tool: { name: 'run_command', args: { command: 'bun test' } } });
  await settle(); assert.equal(pushes.length, 2, 'progress is held back');
  await advance(15_000);
  assert.equal(pushes.length, 3);
  assert.deepEqual([pushes[2].event, pushes[2].priority, pushes[2].state.stage, pushes[2].state.stepsDone, pushes[2].state.stepsTotal], ['update', 5, 'testing', 1, 3]);
  // A wait goes at once, at high priority.
  stream.send('sdk', { type: 'permission_request' }); await settle();
  assert.equal(pushes.length, 4); assert.deepEqual([pushes[3].state.phase, pushes[3].priority], ['waiting', 10]);
  // Nothing changes for four minutes: one quiet push keeps it from going stale.
  await advance(4 * 60_000);
  assert.equal(pushes.length, 5); assert.deepEqual([pushes[4].event, pushes[4].priority, pushes[4].state.phase], ['update', 5, 'waiting']);
  // The phone is open on screen: it updates its own activity, the computer stays quiet.
  phones[0].lastSeenAt = new Date(clock).toISOString();
  stream.send('sdk', { type: 'tool_end' }); await settle();
  assert.equal(pushes.length, 5);
  // The result always goes, and says how long it stays.
  stream.send('done', {}); await settle();
  assert.equal(pushes.length, 6);
  assert.deepEqual([pushes[5].event, pushes[5].state.phase, pushes[5].dismissAt - Math.floor(clock / 1000), 'staleAt' in pushes[5]], ['end', 'done', KEEP_SECONDS.done, false]);
  await advance(10 * 60_000);
  assert.equal(pushes.length, 6, 'nothing after the end: its timers are gone');

  // Apple calls the start token gone: the next turn does not ask again.
  phones[0].lastSeenAt = new Date(clock - 60_000).toISOString();
  refuse = { status: 410, code: 'push_token_gone' };
  tracker.expect('mara', 'phone-a'); turn = tracker.begin('mara'); await settle(); turn.finish('done');
  refuse = null;
  tracker.expect('mara', 'phone-a'); turn = tracker.begin('mara'); await settle(); turn.finish('stopped');
  assert.equal(pushes.length, 6);
  // A relay without Live Activity pushes: one refusal, then quiet for an hour.
  await pusher.register('phone-a', { purpose: 'activity-start', token: 'cd'.repeat(40), environment: 'sandbox' });
  refuse = { status: 404, code: 'route_not_found' };
  tracker.expect('mara', 'phone-a'); turn = tracker.begin('mara'); await settle(); turn.finish('done');
  refuse = null; assert.equal(pusher.status().paused, true);
  tracker.expect('mara', 'phone-a'); turn = tracker.begin('mara'); await settle(); turn.finish('done');
  assert.equal(pushes.length, 6);
  // A registration the relay refuses is reported to the phone, not thrown.
  const down = createActivityPush({ computerID: 'c1', activity: tracker, devices: () => phones, relay: { register: async () => { throw Object.assign(Error('off'), { code: 'route_not_found' }); }, push: async () => {} } });
  assert.deepEqual(await down.register('phone-a', { purpose: 'activity-start', token: 'cd'.repeat(40), environment: 'sandbox' }), { registered: false, delivery: 'unavailable', reason: 'route_not_found' });
  down.close(); pusher.close();
}
console.log('check-mobile-activity: ok');
