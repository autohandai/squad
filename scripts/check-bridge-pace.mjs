#!/usr/bin/env node
// Paced mirror polls and the bridge's change signal (ADR-0322): pure checks
// for src/lib/bridge-pace.js and server/changes.mjs, plus the cached locale
// copy. The measured effect at rest is scripts/check-idle.mjs.
import assert from 'node:assert/strict';
import { IDLE_POLL_MS, bridgeBusy, keepIfSame, pollDelay, pulseState, sameValue, setPulseBusy, setPulseLive, startPacedPoll, wakePolls } from '../src/lib/bridge-pace.js';
import { ChangeNotingMap, bridgeChanges, noteChange, requestChanges, subscribeChanges } from '../server/changes.mjs';
import { emitBridgeEvent } from '../server/events.mjs';
import { getLocaleCopy } from '../src/locales.js';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let checks = 0;
const check = (label, condition) => { checks += 1; assert.ok(condition, label); };

// ---------- pace ----------
check('without the change stream every poll keeps its old interval', pollDelay(1800, { live: false }) === 1800 && pollDelay(2500, {}) === 2500);
check('while something is in flight every poll keeps its old interval', pollDelay(1800, { live: true, busy: true }) === 1800);
check('at rest with the stream open a poll waits the idle interval', pollDelay(1800, { live: true }) === IDLE_POLL_MS && IDLE_POLL_MS === 30_000);
check('a poll slower than the idle interval is never hurried', pollDelay(60_000, { live: true }) === 60_000);

check('a working member is in flight', bridgeBusy({ presence: { a: { state: 'online' }, b: { state: 'working' } } }));
check('a member with an active run is in flight', bridgeBusy({ presence: { a: { state: 'online', activeRuns: 1 } } }));
check('a queued, running or launching run is in flight', ['queued', 'running', 'launching', 'RUNNING'].every((status) => bridgeBusy({ runs: [{ status: 'completed' }, { status }] })));
check('a stream in this window is in flight', bridgeBusy({ streams: 1 }) && bridgeBusy({ extra: true }));
check('finished runs and idle members are at rest', !bridgeBusy({ presence: { a: { state: 'idle' }, b: { state: 'online', activeRuns: 0 } }, runs: [{ status: 'completed' }, { status: 'failed' }, { status: 'stopped' }] }) && !bridgeBusy());

check('equal JSON values are the same', sameValue({ a: [1, { b: 'x' }], c: null }, { c: null, a: [1, { b: 'x' }] }));
check('a changed leaf, a missing key, an extra key or a type change differ', !sameValue({ a: 1 }, { a: 2 }) && !sameValue({ a: 1 }, {}) && !sameValue({}, { a: undefined }) && !sameValue([1], { 0: 1 }) && !sameValue([1, 2], [1]) && !sameValue(null, {}));
const held = [{ id: 'r1', status: 'completed' }];
check('an equal answer keeps the held reference, so React skips the render', keepIfSame([{ id: 'r1', status: 'completed' }])(held) === held);
const changed = [{ id: 'r1', status: 'failed' }];
check('a different answer replaces it', keepIfSame(changed)(held) === changed);

// ---------- the shared pulse and a paced poll ----------
{
  setPulseLive(false); setPulseBusy(null);
  let runs = 0;
  const stop = startPacedPoll(async () => { runs += 1; }, 40, { wakeGapMs: 0 });
  await delay(150);
  check(`without the stream the poll runs at its old interval (${runs} runs in 150 ms)`, runs >= 3);
  setPulseLive(true);
  await delay(80); const atRest = runs; await delay(200);
  check('with the stream open and nothing in flight it rests', runs === atRest);
  wakePolls('changed'); await delay(20);
  check('a change wakes it at once', runs === atRest + 1);
  setPulseBusy(() => true); wakePolls('busy'); await delay(150);
  check(`while something is in flight it runs at its old interval again (${runs - atRest - 1} runs)`, runs - atRest - 1 >= 3);
  setPulseBusy(() => false); await delay(80); const restingAgain = runs;
  setPulseLive(false); await delay(20);
  check('a dropped stream wakes it and it returns to its old interval', runs > restingAgain && pulseState().live === false);
  stop(); const stopped = runs; await delay(120);
  check('a stopped poll never runs again', runs === stopped);
}
{
  setPulseLive(true); setPulseBusy(null);
  let runs = 0, overlapping = 0, inside = 0;
  const stop = startPacedPoll(async () => { runs += 1; inside += 1; if (inside > 1) overlapping += 1; await delay(60); inside -= 1; }, 40, { wakeGapMs: 0 });
  for (let i = 0; i < 5; i += 1) { wakePolls('burst'); await delay(5); }
  await delay(150);
  stop();
  check(`a burst of changes never overlaps runs (${runs} runs)`, overlapping === 0 && runs >= 1 && runs <= 3);
  setPulseLive(false);
}

// ---------- the bridge side ----------
check('reads never count as changes', ['GET', 'HEAD', 'OPTIONS', 'get'].every((method) => !requestChanges(method, '/api/runs')));
check('writes from any client count', ['POST', 'PUT', 'PATCH', 'DELETE'].every((method) => requestChanges(method, '/api/queues/asq_a/pause')));
check('the window\'s own reports and the activity log do not', !requestChanges('POST', '/api/notifications/focus') && !requestChanges('POST', '/api/status/snapshot') && !requestChanges('POST', '/api/members/asq_a/activity'));
check('only API paths count', !requestChanges('POST', '/voice-engine/x'));
{
  const seen = [];
  const listener = (topic) => seen.push(topic);
  bridgeChanges.on('change', listener);
  const runs = new ChangeNotingMap('runs', [['seed', {}]]);
  check('seeding a run table notes nothing', seen.length === 0 && runs.size === 1);
  runs.set('r1', { status: 'running' }); runs.delete('missing'); runs.delete('r1'); runs.clear(); runs.clear();
  check('adding or removing a run notes a change; a no-op delete or clear does not', JSON.stringify(seen) === JSON.stringify(['runs', 'runs', 'runs']));
  check('the run table is still a Map', runs instanceof Map);
  seen.length = 0;
  emitBridgeEvent('chat.started', { memberId: 'a' });
  check('every bridge event is a change', seen.includes('chat.started'));
  bridgeChanges.off('change', listener);
}
{
  const sent = [];
  const unsubscribe = subscribeChanges((topics) => sent.push(topics), { coalesceMs: 30 });
  noteChange('runs'); noteChange('queues'); noteChange('runs');
  await delay(60);
  noteChange('goals');
  await delay(60);
  unsubscribe(); noteChange('late'); await delay(60);
  check('changes within the window are sent once, then the next burst', JSON.stringify(sent) === JSON.stringify([['runs', 'queues'], ['goals']]));
}

// ---------- the locale copy ----------
{
  const first = getLocaleCopy('en'), second = getLocaleCopy('en');
  check('the merged copy is built once per locale', first === second && first.roleLabels === second.roleLabels);
  check('different locales still get their own copy', getLocaleCopy('pt-BR') !== first && getLocaleCopy('pt-BR') === getLocaleCopy('pt-BR') && getLocaleCopy('pt-BR').statusLabels !== first.statusLabels);
}

console.log(`Bridge pace checks passed (${checks}): idle interval, in-flight detection, equal answers, paced poll, change signal, coalescing, locale copy.`);
