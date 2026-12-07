import assert from 'node:assert/strict';
import { phoneHistory } from '../server/mobile/history.mjs';

const member = { id: 'eva', name: 'Eva', conversationStartedAt: '2026-12-01T00:00:00Z' };
const at = '2026-12-07T00:00:00Z';
const saved = [{ id: 'note', role: 'agent', body: 'Folder added', createdAt: at },
  { id: 'one-u', requestId: 'one', role: 'user', body: 'Hi', startedAt: at },
  { id: 'one-a', requestId: 'one', role: 'agent', status: 'loading', body: 'Thinking', startedAt: at }];
const incoming = [{ ...saved[1] }, { ...saved[2], status: 'complete', body: 'Ready', runId: 'run-1' }];
const queue = { memberId: 'eva', paused: true, pauseReason: 'Paused', items: [
  { id: 'waiting', status: 'queued', text: 'Hi', createdAt: at, clientRequestId: 'mobile_phone_receipt1' },
  { id: 'cancel', status: 'cancelled', text: 'Hi', createdAt: at, clientRequestId: 'mobile_phone_receipt2' },
  { id: 'other', status: 'cancelled', createdAt: at, clientRequestId: 'mobile_other_receipt3' },
] };
const view = phoneHistory({ member, saved, incoming, queue, deviceID: 'phone' });
assert.deepEqual(view.turns.map(t => [t.id, t.prompt, t.reply]), [
  ['note', '', 'Folder added'], ['one', 'Hi', 'Ready'], ['queue-waiting', 'Hi', 'Paused'],
]);
assert.deepEqual(view.acknowledgedRequests.sort(), ['receipt1', 'receipt2']);
assert.equal(view.turns[1].status, 'complete');
assert.equal(view.turns[2].status, 'queued');
const old = [{ id: 'old-u', requestId: 'old', role:'user', body:'Archived', startedAt:'2026-11-01T00:00:00Z' }];
assert.equal(phoneHistory({ member, saved: [], incoming: old, deviceID:'phone' }).turns.length, 0);
const repeated = phoneHistory({ member, saved, deviceID: 'phone', incoming: [
  ...incoming, { ...incoming[0], id: 'two-u', requestId: 'two' },
  { ...incoming[1], id: 'two-a', requestId: 'two', body: 'Second answer' },
] });
assert.equal(repeated.turns.find(turn => turn.id === 'two')?.reply, 'Second answer');
console.log('PASS desktop-only rows, settled replies, paused queue, device-scoped delivery receipts and active chat boundary');

// Old held receipts must not displace the reply the phone is following.
const backlog = Array.from({ length: 70 }, (_, index) => ({ id: String(index), status: 'queued', text: 'Old', createdAt: at }));
const latest = { id: 'recent', status: 'done', text: 'New', reply: 'Just answered', startedAt: '2026-12-08T02:00:00Z', updatedAt: '2026-12-08T02:00:01Z' };
assert.ok(phoneHistory({ member, queue: { memberId: member.id, items: [...backlog, latest] }, deviceID: 'phone' }).turns.some(t => t.id === 'queue-recent' && t.reply === latest.reply));
