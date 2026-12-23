// Host contract 0.18 (ADR-0324): phone notifications. The computer's half
// without a relay: what it seals, when it pushes and when it stays quiet.
// services/squad-api/test/push.test.ts runs the same code through the
// Worker to a fake APNs.
import assert from 'node:assert/strict';
import { createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMobileService } from '../server/mobile/service.mjs';
import { createPushNotifier, pushKey, sealPush, threadKey, toolPhrase } from '../server/mobile/push.mjs';
import { openPacket, sealPacket } from '../server/mobile/protocol.mjs';

const open = (sealed, key, computerID, pushID) => {
  const bytes = Buffer.from(sealed, 'base64'), decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(`autohand-squad.push/1/${computerID}/${pushID}`)); decipher.setAuthTag(bytes.subarray(-16));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString());
};

// The vector SquadMobileCore's PushTests opens (squad-mobile ADR-0042).
assert.equal(pushKey(Buffer.alloc(32, 7).toString('base64')).toString('hex'), '5f5a97e028edfa4cd525b940aa8f9b35192de148e6d18a1e7fc6fee446f01999');
const key = pushKey(randomBytes(32)), sealed = sealPush({ title: 'Mara' }, key, { computerID: 'c1', pushID: 'p1' });
assert.deepEqual(open(sealed, key, 'c1', 'p1'), { title: 'Mara' });
assert.throws(() => open(sealed, key, 'c1', 'p2'), 'bound to its push id');
assert.equal(threadKey('c1', 'mara'), threadKey('c1', 'mara')); assert.notEqual(threadKey('c1', 'mara'), threadKey('c1', 'noah'));
assert.equal(toolPhrase('run_command'), 'Asks to run a command');
assert.equal(toolPhrase('write_file'), 'Asks to change files');
assert.equal(toolPhrase(''), 'Asks for permission');

const directory = await mkdtemp(join(tmpdir(), 'squad-mobile-push-'));
try {
  let registered = 0, clock = Date.now();
  const service = await createMobileService({ directory, computerName: 'Check', assertCurrent: async () => {}, execute: async () => ({}), afterPushToken: async () => { registered++; return { delivery: 'relay' }; }, now: () => clock });
  const offer = await service.createOffer('http://127.0.0.1:1');
  const deviceID = randomUUID(), deviceKey = randomBytes(32), pairKey = Buffer.from(offer.secret, 'base64');
  const send = async (command, parameters = {}, pair = false) => openPacket(await service.packet(sealPacket({ issuedAt: clock / 1000, command, parameters }, pair ? pairKey : deviceKey,
    { kind: pair ? 'pair' : 'device', computerID: offer.computerID, peerID: pair ? offer.pairingID : deviceID, requestID: randomUUID() }, 'request')), pair ? pairKey : deviceKey, 'response');
  await send('pair.claim', { deviceID, deviceName: 'Phone', deviceKey: deviceKey.toString('base64') }, true);
  await service.approve(offer.pairingID, service.status().pending.code);

  assert.match((await send('push.register', { token: 'not-hex', environment: 'sandbox' })).error, /invalid/, 'a malformed token is refused');
  assert.deepEqual((await send('push.register', { token: 'ab'.repeat(32), environment: 'production' })).data, { registered: true, delivery: 'relay' });
  assert.deepEqual(service.pushTarget(deviceID), { token: 'ab'.repeat(32), environment: 'production' });

  const events = new EventEmitter(), delivered = [];
  let answer = async () => ({ sent: true });
  const cards = new Map();
  const notifier = createPushNotifier({ service, events, now: () => clock, memberName: async () => 'Mara',
    cards: { get: id => cards.get(id), set: async (id, entry) => cards.set(id, entry) },
    deliver: async (id, request) => { delivered.push({ id, request }); return answer(); } });
  // Long enough to show that nothing more happens. What must happen is waited for: it can include a disk write.
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  const until = async (ready, label) => {
    for (const end = Date.now() + 10_000; !ready(); await new Promise(resolve => setTimeout(resolve, 5))) assert.ok(Date.now() < end, `timed out: ${label}`);
  };
  const pushes = total => until(() => delivered.length >= total, `${total} pushes`);

  events.emit('permission.pending', { memberId: 'mara', runId: 'r', requestId: 'q1', tool: 'run_command', description: 'npm test' });
  await settle();
  assert.equal(delivered.length, 0, 'the phone reached the computer moments ago: it is on screen');

  clock += 60_000;
  events.emit('permission.pending', { memberId: 'mara', runId: 'r', requestId: 'q2', tool: 'run_command', description: 'npm test' });
  events.emit('permission.pending', { memberId: 'mara', runId: 'r', requestId: 'q2', tool: 'run_command', description: 'npm test' });
  await pushes(1); await settle();
  assert.equal(delivered.length, 1, 'once per request');
  const { request } = delivered[0];
  assert.deepEqual(Object.keys(request).sort(), ['cardID', 'kind', 'pushID', 'sealed', 'thread']);
  assert.deepEqual(open(request.sealed, pushKey(deviceKey), offer.computerID, request.pushID), { kind: 'permission', memberID: 'mara', cardID: 'permission:q2', title: 'Mara', subtitle: 'Asks to run a command', body: 'npm test' });
  assert.equal(cards.get('permission:q2').title, 'Mara asks to use run_command', 'the card the phone answers keeps the name');

  // A reply the phone asked for, when it is done; not replies it did not ask for.
  events.emit('chat.finished', { memberId: 'noah', status: 'completed', preview: 'Not asked' });
  notifier.awaitReply(deviceID, 'mara', 'first');
  notifier.awaitReply(deviceID, 'mara', 'second');
  const finished = (id, preview) => events.emit('queue.finished', { memberId: 'mara', status: 'done', clientRequestId: `mobile_${deviceID}_${id}`, preview });
  events.emit('chat.finished', { memberId: 'mara', status: 'completed', preview: 'Another desktop turn.' });
  finished('second', 'Second reply.');
  finished('first', 'First reply.');
  finished('second', 'Duplicate.');
  await pushes(3); await settle();
  assert.deepEqual(delivered.slice(1).map(({ request }) => open(request.sealed, pushKey(deviceKey), offer.computerID, request.pushID).body).sort(), ['First reply.', 'Second reply.']);

  // A scheduled job finished (ADR-0326 hook): one push to the away phone.
  await notifier.jobFinished({ jobId: 'j1', runId: 'jr1', memberId: 'mara', memberName: 'Mara', title: 'Morning check', status: 'completed', preview: 'All green.', lateMinutes: 3 });
  await notifier.jobFinished({ jobId: 'j1', runId: 'jr1', memberId: 'mara', memberName: 'Mara', title: 'Morning check', status: 'completed', preview: 'All green.', lateMinutes: 3 });
  assert.equal(delivered.length, 4, 'one push per job run');
  assert.deepEqual(open(delivered.at(-1).request.sealed, pushKey(deviceKey), offer.computerID, delivered.at(-1).request.pushID),
    { kind: 'reply', memberID: 'mara', title: 'Mara · Morning check', subtitle: 'Job finished', body: 'Ran 3 min late · All green.' });

  // Apple says the token is gone: the computer forgets it.
  answer = async () => { throw Object.assign(Error('gone'), { status: 410, code: 'push_token_gone' }); };
  events.emit('question.pending', { memberId: 'mara', requestId: 'ask-1', question: 'Which branch?' });
  await until(() => !service.pushTarget(deviceID), 'the computer forgets the token');
  await send('push.register', { token: 'cd'.repeat(32), environment: 'sandbox' });
  clock += 60_000;

  // A relay without an APNs key: paused for an hour, not retried per event.
  answer = async () => { throw Object.assign(Error('unavailable'), { status: 503, code: 'push_unavailable' }); };
  events.emit('question.pending', { memberId: 'mara', requestId: 'ask-2', question: 'Which branch?' });
  await until(() => notifier.status().paused, 'paused after 503');
  const count = delivered.length;
  events.emit('question.pending', { memberId: 'mara', requestId: 'ask-3', question: 'And now?' });
  await settle();
  assert.equal(delivered.length, count, 'paused after 503');
  assert.equal(notifier.status().paused, true);
  notifier.close();
  assert.ok(registered >= 2);
  console.log('mobile push: sealing, presence, dedupe, replies, gone tokens and pauses hold');
} finally { await rm(directory, { recursive: true, force: true }); }
