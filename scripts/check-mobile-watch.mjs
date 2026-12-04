// Host contract 0.20 (ADR-0330, squad-mobile ADR-0048): Apple Watch.
//
// The Watch speaks as the phone it belongs to, with a key derived from the
// phone's pairing key, for a short list of commands. First the service alone
// (what the key opens and what it is refused), then the real owner-bound
// bridge (what a Watch can read and send).
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMobileService } from '../server/mobile/service.mjs';
import { openPacket, sealPacket } from '../server/mobile/protocol.mjs';
import { WATCH_COMMANDS, WATCH_UNAVAILABLE, assertWatchAllows, watchKey } from '../server/mobile/watch.mjs';
import { pushKey } from '../server/mobile/push.mjs';
import { startMobileFixture } from './lib/mobile-fixture.mjs';

// The vector SquadMobileCore's WatchTests derives (squad-mobile ADR-0048).
assert.equal(watchKey(Buffer.alloc(32, 7).toString('base64')).toString('hex'), '6990bf6e645d749a175f4d23d1d2352fe471cb78f6591c414c1a82a88ae83d35');
assert.notEqual(watchKey(Buffer.alloc(32, 7)).toString('hex'), pushKey(Buffer.alloc(32, 7)).toString('hex'), 'not the notification key');
assert.throws(() => watchKey(Buffer.alloc(31)), /Invalid/);
assert.deepEqual([...WATCH_COMMANDS], ['snapshot', 'inbox', 'conversation', 'message', 'card.act', 'question.answer']);
assert.doesNotThrow(() => assertWatchAllows('card.act', { cardID: 'permission:q1', action: 'allow_once' }));
assert.doesNotThrow(() => assertWatchAllows('card.act', { cardID: 'permission:q1', action: 'deny_once' }));
assert.throws(() => assertWatchAllows('card.act', { cardID: 'permission:q1', action: 'allow_session' }), 'nothing that outlives the question');
assert.throws(() => assertWatchAllows('card.act', { cardID: 'team:r:1', action: 'create' }), 'a team is not created from a wrist');
assert.throws(() => assertWatchAllows('card.act', { cardID: 'schedule:p', action: 'confirm' }));
assert.doesNotThrow(() => assertWatchAllows('message', { memberID: 'eva', text: 'Thanks' }));
assert.throws(() => assertWatchAllows('message', { memberID: 'eva', text: 'Thanks', attachments: ['phone-file'] }), /unavailable from Apple Watch/);
assert.throws(() => assertWatchAllows('snapshot', { since: '' }), 'incremental refresh stays the phone’s');
for (const command of ['device.disconnect', 'push.register', 'delegate', 'group.message', 'member.update', 'member.runtime.set', 'marketplace.add', 'marketplace.publish', 'feedback.send', 'avatar', 'pair.claim'])
  assert.throws(() => assertWatchAllows(command, {}), new RegExp(WATCH_UNAVAILABLE.slice(0, 30)), `${command} needs the phone`);

const directory = await mkdtemp(join(tmpdir(), 'squad-mobile-watch-'));
try {
  let clock = Date.now();
  const ran = [];
  const service = await createMobileService({ directory, computerName: 'Check', assertCurrent: async () => {}, now: () => clock,
    execute: async (command, parameters, meta) => { ran.push({ command, parameters, meta }); return command === 'snapshot' ? { capabilities: ['cards', 'watch'], members: [] } : { command }; } });
  async function pair() {
    const offer = await service.createOffer('http://127.0.0.1:1');
    const deviceID = randomUUID(), deviceKey = randomBytes(32), pairKey = Buffer.from(offer.secret, 'base64');
    const packet = sealPacket({ issuedAt: clock / 1000, command: 'pair.claim', parameters: { deviceID, deviceName: 'Phone', deviceKey: deviceKey.toString('base64') } }, pairKey,
      { kind: 'pair', computerID: offer.computerID, peerID: offer.pairingID, requestID: randomUUID() }, 'request');
    await service.packet(packet);
    await service.approve(offer.pairingID, service.status().pending.code);
    return { deviceID, deviceKey, computerID: offer.computerID };
  }
  const phone = await pair();
  const send = async (key, command, parameters = {}, { peerID = phone.deviceID, requestID = randomUUID(), via = 'relay' } = {}) => {
    const packet = sealPacket({ issuedAt: clock / 1000, command, parameters }, key, { kind: 'device', computerID: phone.computerID, peerID, requestID }, 'request');
    const reply = await service.packet(packet, via);
    return { reply, opened: key2 => openPacket(reply, key2, 'response') };
  };
  const wrist = watchKey(phone.deviceKey);

  // The Watch key opens a packet and the reply comes back under the same key.
  const seenBefore = service.status().devices[0].lastSeenAt;
  clock += 60_000;
  const first = await send(wrist, 'snapshot');
  assert.deepEqual(first.opened(wrist).data.capabilities, ['cards', 'watch'], 'whole replies only: `sync` is not offered to a Watch');
  assert.throws(() => first.opened(phone.deviceKey), 'the phone’s key does not open a reply meant for the Watch');
  assert.equal(ran.at(-1).meta.watch, true, 'the command knows it came from a Watch');
  assert.equal(ran.at(-1).meta.deviceID, phone.deviceID, 'as the phone it belongs to');
  assert.equal(service.status().devices[0].lastSeenAt, seenBefore, 'a Watch asking does not count as the phone being on screen');
  const own = await send(phone.deviceKey, 'snapshot');
  assert.deepEqual(own.opened(phone.deviceKey).data.capabilities, ['cards', 'watch', 'sync'], 'the phone is offered sync as before');
  assert.equal(ran.at(-1).meta.watch, undefined);
  assert.notEqual(service.status().devices[0].lastSeenAt, seenBefore, 'the phone’s own packet still counts');

  // Only the short list.
  const before = ran.length;
  for (const [command, parameters] of [['device.disconnect', {}], ['push.register', { token: null }], ['delegate', { memberID: 'mara', title: 'x' }], ['member.update', {}],
    ['card.act', { cardID: 'permission:q1', action: 'allow_session' }], ['card.act', { cardID: 'team:r:1', action: 'create' }], ['snapshot', { since: '' }]]) {
    const refused = (await send(wrist, command, parameters)).opened(wrist);
    assert.equal(refused.ok, false); assert.equal(refused.error, WATCH_UNAVAILABLE, `${command} is refused in words a Watch can show`);
  }
  assert.equal(ran.length, before, 'nothing refused reached a command');
  assert.equal(service.status().devices.length, 1, 'a Watch cannot disconnect the phone');

  // One answer, whichever device sends it: receipts are the phone's.
  const receipt = `push-${randomUUID()}`, decision = { cardID: 'permission:q9', action: 'allow_once' };
  const fromWatch = (await send(wrist, 'card.act', decision, { requestID: receipt })).opened(wrist);
  const fromPhone = (await send(phone.deviceKey, 'card.act', decision, { requestID: receipt })).opened(phone.deviceKey);
  assert.deepEqual(fromWatch, fromPhone);
  assert.equal(ran.filter(row => row.command === 'card.act').length, 1, 'the same notification answered on the Watch and the phone runs once');
  assert.equal((await send(wrist, 'card.act', { cardID: 'permission:q9', action: 'deny_once' }, { requestID: receipt })).opened(wrist).ok, false, 'a receipt cannot change its answer');
  assert.equal((await send(wrist, 'message', { memberID: 'mara', text: 'Ship it' })).opened(wrist).ok, true);
  assert.equal((await send(wrist, 'question.answer', { questionID: 'ask-1', answer: 'Yes' })).opened(wrist).ok, true);

  // Another phone's Watch key is a stranger; an unpaired phone's Watch too.
  const other = await pair();
  await assert.rejects(send(watchKey(other.deviceKey), 'snapshot'), /not connected/, 'a Watch key opens only its own phone’s packets');
  await service.revoke(phone.deviceID);
  await assert.rejects(send(wrist, 'snapshot'), /not connected/, 'disconnecting the phone disconnects its Watch');
} finally { await rm(directory, { recursive: true, force: true }); }

// The real bridge: what a Watch reads and sends.
const { bridge, member } = await startMobileFixture();
try {
  const configured = await bridge.api('/api/mobile/config', 'PUT', { enabled: true, local: true, relay: false, tunnel: false, endpoint: '', port: 0 });
  assert.equal(configured.success, true, configured.error);
  const created = await bridge.api('/api/mobile/pair', 'POST', {});
  const offer = JSON.parse(Buffer.from(new URL(created.data.link).searchParams.get('data'), 'base64url').toString());
  const endpoint = `http://127.0.0.1:${new URL(offer.endpoint).port}/v1/mobile`;
  const deviceID = randomUUID(), key = randomBytes(32), pairKey = Buffer.from(offer.secret, 'base64'), wrist = watchKey(key);
  async function request(secret, command, parameters = {}, { pair = false, id = randomUUID() } = {}) {
    const packet = sealPacket({ issuedAt: Date.now() / 1000, command, parameters }, secret,
      { kind: pair ? 'pair' : 'device', computerID: offer.computerID, peerID: pair ? offer.pairingID : deviceID, requestID: id }, 'request');
    const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(packet) });
    assert.equal(response.ok, true);
    return openPacket(await response.json(), secret, 'response');
  }
  await request(pairKey, 'pair.claim', { deviceID, deviceName: 'Contract 0.20 iPhone', deviceKey: key.toString('base64') }, { pair: true });
  const code = (await bridge.api('/api/mobile/status')).data.pending.code;
  assert.equal((await bridge.api('/api/mobile/approve', 'POST', { pairingID: offer.pairingID, code })).success, true);

  const phoneView = (await request(key, 'snapshot')).data;
  for (const capability of ['watch', 'questions', 'sync']) assert.ok(phoneView.capabilities.includes(capability), `the phone is told about ${capability}`);
  const snapshot = (await request(wrist, 'snapshot')).data;
  assert.ok(snapshot.capabilities.includes('watch') && !snapshot.capabilities.includes('sync'));
  assert.ok(snapshot.members.some(row => row.id === member.id), 'the Watch sees the same members');
  const inbox = (await request(wrist, 'inbox')).data;
  assert.deepEqual(inbox.questions, [], 'questions members asked the person, none now');
  assert.ok(Array.isArray(inbox.decisions));
  assert.deepEqual((await request(key, 'inbox')).data.questions, [], 'the phone gets the same list');

  // A reply from the Watch is a message from the phone it belongs to.
  const receipt = randomUUID();
  const sent = await request(wrist, 'message', { memberID: member.id, text: 'From my wrist' }, { id: receipt });
  assert.equal(sent.ok, true, sent.error);
  assert.deepEqual(await request(wrist, 'message', { memberID: member.id, text: 'From my wrist' }, { id: receipt }), sent, 'a retry is the same receipt');
  let turns = [];
  for (let attempt = 0; attempt < 100 && !turns.some(turn => turn.prompt === 'From my wrist' && turn.reply); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 200));
    turns = (await request(wrist, 'conversation', { memberID: member.id })).data.turns;
  }
  assert.equal(turns.filter(turn => turn.prompt === 'From my wrist').length, 1, 'one turn');
  assert.ok(turns.find(turn => turn.prompt === 'From my wrist').reply, 'and the member’s reply is readable on the Watch');
  assert.equal((await request(key, 'conversation', { memberID: member.id })).data.turns.length, turns.length, 'the phone shows the same chat');

  // A question nobody is asking any more says so instead of failing.
  const late = await request(wrist, 'question.answer', { questionID: `ask-${randomUUID()}`, answer: 'Yes' });
  assert.equal(late.ok, true); assert.equal(late.data.answered, false); assert.match(late.data.reason, /no longer waiting/);
  assert.equal((await request(wrist, 'question.answer', { questionID: 'not-a-question', answer: 'Yes' })).ok, false);
  // And the rest stays the phone's.
  assert.equal((await request(wrist, 'tasks')).error, WATCH_UNAVAILABLE);
  assert.equal((await request(wrist, 'device.disconnect')).error, WATCH_UNAVAILABLE);
  assert.equal((await request(key, 'snapshot')).ok, true, 'the phone is still paired');
  console.log('PASS Apple Watch: a key derived from the phone’s opens only the short list (see, answer once, read, reply); receipts are shared with the phone, presence is not, and disconnecting the phone disconnects the Watch.');
} finally { await bridge.close(); }
