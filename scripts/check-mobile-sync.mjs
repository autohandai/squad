import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSyncState, delta, fingerprint } from '../server/mobile/sync.mjs';
import { createMobileService } from '../server/mobile/service.mjs';
import { openPacket, sealPacket } from '../server/mobile/protocol.mjs';

// The phone's side of contract 0.15, written the way SquadMobileCore's
// SyncReply applies it, so the round trip is checked end to end here too.
const at = (item, path) => path.split('.').reduce((value, key) => value?.[key], item);
function apply(held, reply) {
  const { sync, ...rest } = reply;
  if (!sync) return { data: reply, etag: null };
  if (!sync.base && !sync.unchanged) return { data: rest, etag: sync.etag };
  assert.ok(held && (sync.unchanged || held.etag === sync.base), 'the phone holds the base it named');
  if (sync.unchanged) return { data: held.data, etag: sync.etag };
  const data = structuredClone(held.data);
  for (const [key, value] of Object.entries(sync.set)) data[key] = value;
  for (const key of sync.unset) delete data[key];
  for (const [key, change] of Object.entries(sync.collections)) {
    const byID = new Map(data[key].map(item => [at(item, change.key), item]));
    for (const item of change.upsert) byID.set(at(item, change.key), item);
    const ids = change.ids || data[key].map(item => at(item, change.key));
    data[key] = ids.map(id => { assert.ok(byID.has(id), `item ${id} is known`); return byID.get(id); });
  }
  return { data, etag: sync.etag };
}
const withoutConnectedAt = data => data.computer ? { ...data, computer: { ...data.computer, connectedAt: 'x' } } : data;

const member = index => ({ id: `member-${index}`, name: `Member ${index}`, role: 'Engineer', presence: 'online', harness: 'codex', voice: 'f06', lastMessageAt: `2026-12-0${1 + (index % 3)}T10:00:00.000Z` });
const snapshot = () => ({ computer: { id: 'c', name: 'Mac', version: '0.1.0', connectedAt: new Date().toISOString() }, capabilities: ['groups', 'sync'],
  members: Array.from({ length: 30 }, (_, index) => member(index)), groups: [{ id: 'g1', name: 'Launch', memberIDs: ['member-1'], lastMessageAt: null, preview: null }] });

// 1. Nothing changed: the reply is a few dozen bytes, whatever the roster.
{
  const sync = createSyncState(), device = randomUUID();
  const first = sync.reply({ deviceID: device, command: 'snapshot', parameters: {}, since: '', data: snapshot() });
  assert.ok(first.sync.etag && first.members.length === 30, 'an empty `since` gets the whole reply with its etag');
  const again = sync.reply({ deviceID: device, command: 'snapshot', parameters: {}, since: first.sync.etag, data: snapshot() });
  assert.deepEqual(again, { sync: { etag: first.sync.etag, unchanged: true } }, 'a fresh connectedAt alone is not a change');
  assert.ok(JSON.stringify(again).length < 60);
}

// 2. One member changed: only that member travels, and the phone rebuilds the rest.
{
  const sync = createSyncState(), device = randomUUID();
  const before = snapshot(), first = sync.reply({ deviceID: device, command: 'snapshot', parameters: {}, since: '', data: before });
  const after = snapshot(); after.members[7].presence = 'working'; after.members[7].lastMessageAt = '2026-12-03T09:00:00.000Z';
  const reply = sync.reply({ deviceID: device, command: 'snapshot', parameters: {}, since: first.sync.etag, data: after });
  assert.equal(reply.sync.base, first.sync.etag);
  assert.deepEqual(Object.keys(reply.sync.set), [], 'no top-level field changed');
  assert.deepEqual(reply.sync.collections.members.upsert.map(row => row.id), ['member-7']);
  assert.equal(reply.sync.collections.members.ids, undefined, 'the same ids in the same order send no order');
  assert.deepEqual(withoutConnectedAt(apply(apply(null, first), reply).data), withoutConnectedAt(after));
}

// 3. Reorder, insert and remove: ids carry the new order.
{
  const sync = createSyncState(), device = randomUUID();
  const turns = Array.from({ length: 30 }, (_, index) => ({ id: `t${index}`, prompt: `Question ${index}`, reply: 'x'.repeat(800), status: 'completed', error: '' }));
  const first = sync.reply({ deviceID: device, command: 'conversation', parameters: { memberID: 'a' }, since: '', data: { turns } });
  const next = [...turns.slice(1), { id: 't30', prompt: 'New', reply: '', status: 'running', error: '' }];
  const reply = sync.reply({ deviceID: device, command: 'conversation', parameters: { memberID: 'a' }, since: first.sync.etag, data: { turns: next } });
  assert.deepEqual(reply.sync.collections.turns.upsert.map(turn => turn.id), ['t30']);
  assert.equal(reply.sync.collections.turns.ids.length, 30);
  const held = { data: { turns }, etag: first.sync.etag };
  assert.deepEqual(apply(held, reply).data, { turns: next });
  assert.ok(JSON.stringify(reply).length < 1200, `a new turn on a long chat is small: ${JSON.stringify(reply).length} bytes`);
  // Parameters are part of the key: another member's chat is its own history.
  const other = sync.reply({ deviceID: device, command: 'conversation', parameters: { memberID: 'b' }, since: first.sync.etag, data: { turns: next } });
  assert.ok(other.turns && other.sync.etag && !other.sync.base, 'a since from a different chat gets the whole reply');
}

// 4. Unknown or evicted base, field removal, nested keys, and lists that cannot be keyed.
{
  const sync = createSyncState({ maxKeys: 2 }), device = randomUUID();
  const whole = sync.reply({ deviceID: device, command: 'inbox', parameters: {}, since: 'not-a-known-etag', data: { decisions: [], stopped: [] } });
  assert.deepEqual(whole, { decisions: [], stopped: [], sync: { etag: whole.sync.etag } }, 'an unknown since gets the whole reply');
  const card = id => ({ memberID: 'm', memberName: 'M', at: '', card: { id, state: 'pending', title: id, detail: 'Run the migration script against the staging database. '.repeat(4) } });
  const a = sync.reply({ deviceID: device, command: 'inbox', parameters: {}, since: whole.sync.etag, data: { decisions: [card('permission:1'), card('permission:2')], stopped: [] } });
  const b = sync.reply({ deviceID: device, command: 'inbox', parameters: {}, since: a.sync.etag, data: { decisions: [card('permission:2')], stopped: [{ memberID: 'm', title: 'Stopped' }] } });
  assert.deepEqual(b.sync.collections.decisions, { key: 'card.id', upsert: [], ids: ['permission:2'] }, 'inbox decisions are keyed by their card id');
  assert.deepEqual(Object.keys(b.sync.set), ['stopped'], 'a list without ids travels whole when it changes');
  const dup = sync.reply({ deviceID: device, command: 'tasks', parameters: {}, since: '', data: { tasks: [{ id: 'x' }, { id: 'x' }] } });
  assert.ok(Array.isArray(dup.tasks), 'duplicate ids fall back to sending the list whole');
  sync.reply({ deviceID: device, command: 'announcements', parameters: {}, since: '', data: { announcements: [] } });
  const evicted = sync.reply({ deviceID: device, command: 'inbox', parameters: {}, since: b.sync.etag, data: { decisions: [], stopped: [] } });
  assert.ok(evicted.decisions && !evicted.sync.base, 'an evicted entry answers with the whole reply');
  const removed = fingerprint('snapshot', { members: [], groups: [] }), kept = fingerprint('snapshot', { members: [] });
  assert.deepEqual(delta(removed, kept, { members: [] }).unset, ['groups'], 'a field that went is named');
  assert.equal(sync.reply({ deviceID: device, command: 'message', parameters: {}, since: '', data: { messageID: 'x' } }).sync, undefined, 'only synced commands change shape');
}

// 5. Randomised round trips: whatever changes, the phone rebuilds exactly the computer's reply.
{
  const sync = createSyncState(), device = randomUUID();
  let data = { messages: Array.from({ length: 60 }, (_, index) => ({ id: `m${index}`, body: randomBytes(20).toString('hex'), status: 'complete' })) };
  let held = apply(null, sync.reply({ deviceID: device, command: 'group.conversation', parameters: { groupID: 'g' }, since: '', data }));
  for (let round = 0; round < 300; round++) {
    data = structuredClone(data);
    const roll = Math.random();
    if (roll < 0.3) data.messages.push({ id: `n${round}`, body: 'new', status: 'loading' });
    else if (roll < 0.5 && data.messages.length) data.messages.shift();
    else if (roll < 0.8 && data.messages.length) data.messages[Math.floor(Math.random() * data.messages.length)].body += ' more';
    else if (roll < 0.9) data.messages.reverse();
    const reply = sync.reply({ deviceID: device, command: 'group.conversation', parameters: { groupID: 'g' }, since: held.etag, data });
    held = apply(held, reply);
    assert.deepEqual(held.data, data, `round ${round} rebuilds the reply`);
  }
}

// 6. Through the real encrypted service: old phones are unchanged, new phones sync, `since` never reaches the command.
{
  const directory = await mkdtemp(join(tmpdir(), 'squad-mobile-sync-'));
  try {
    const seen = [];
    let roster = snapshot();
    const service = await createMobileService({ directory, computerName: 'Mac', assertCurrent: async () => {},
      execute: async (command, parameters) => { seen.push({ command, parameters }); if (command === 'snapshot') return structuredClone(roster); if (command === 'message') return { messageID: 'q1', status: 'queued' }; throw Error('This action is unavailable from a phone.'); } });
    const offer = await service.createOffer('http://127.0.0.1:1');
    const deviceID = randomUUID(), key = randomBytes(32), pairKey = Buffer.from(offer.secret, 'base64');
    const send = async (command, parameters, pair = false) => {
      const secret = pair ? pairKey : key, requestID = randomUUID();
      const packet = sealPacket({ issuedAt: Date.now() / 1000, command, parameters }, secret, { kind: pair ? 'pair' : 'device', computerID: offer.computerID, peerID: pair ? offer.pairingID : deviceID, requestID }, 'request');
      return openPacket(await service.packet(packet), secret, 'response');
    };
    await send('pair.claim', { deviceID, deviceName: 'Sync iPhone', deviceKey: key.toString('base64') }, true);
    await service.approve(offer.pairingID, service.status().pending.code);
    const old = await send('snapshot', {});
    assert.equal(old.ok, true); assert.equal(old.data.sync, undefined, 'a phone that never sends since gets the reply it always had');
    assert.ok(old.data.capabilities.includes('sync'), 'the computer says it can sync');
    const first = await send('snapshot', { since: '' });
    assert.ok(first.data.sync.etag && first.data.members.length === 30);
    assert.deepEqual(seen.at(-1).parameters, {}, 'the command never sees since');
    const same = await send('snapshot', { since: first.data.sync.etag });
    assert.deepEqual(same.data, { sync: { etag: first.data.sync.etag, unchanged: true } });
    roster = snapshot(); roster.members[3].role = 'Lead';
    const changed = await send('snapshot', { since: first.data.sync.etag });
    assert.deepEqual(changed.data.sync.collections.members.upsert.map(row => row.role), ['Lead']);
    assert.match(JSON.stringify(await send('snapshot', { since: 'bad etag!' })), /invalid/, 'a malformed since is refused like any invalid parameter');
    assert.match(JSON.stringify(await send('message', { memberID: 'a', text: 'hi', since: '' })), /"ok":true/, 'since on an unsynced command reaches the command, which decides');
    assert.ok('since' in seen.at(-1).parameters);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

// 7. Reads no longer wait behind a slow snapshot; effects keep their turn; a read that outlives its pairing is refused.
{
  const directory = await mkdtemp(join(tmpdir(), 'squad-mobile-reads-'));
  try {
    const order = [], gates = {};
    const gate = name => new Promise(resolve => { gates[name] = resolve; });
    const service = await createMobileService({ directory, computerName: 'Mac', assertCurrent: async () => {},
      execute: async command => {
        order.push(`start ${command}`);
        if (command === 'snapshot') await gate('snapshot');
        if (command === 'message') await gate('message');
        order.push(`end ${command}`);
        return command === 'message' ? { messageID: randomUUID(), status: 'queued' } : { turns: [] };
      } });
    const offer = await service.createOffer('http://127.0.0.1:1');
    const deviceID = randomUUID(), key = randomBytes(32);
    const seal = (command, parameters, pair = false) => sealPacket({ issuedAt: Date.now() / 1000, command, parameters }, pair ? Buffer.from(offer.secret, 'base64') : key,
      { kind: pair ? 'pair' : 'device', computerID: offer.computerID, peerID: pair ? offer.pairingID : deviceID, requestID: randomUUID() }, 'request');
    await service.packet(seal('pair.claim', { deviceID, deviceName: 'Reads iPhone', deviceKey: key.toString('base64') }, true));
    await service.approve(offer.pairingID, service.status().pending.code);
    const tick = () => new Promise(resolve => setTimeout(resolve, 20));

    const slow = service.packet(seal('snapshot', {}));
    await tick();
    const chat = await service.packet(seal('conversation', { memberID: 'eva' }));
    assert.equal(openPacket(chat, key, 'response').ok, true);
    assert.deepEqual(order, ['start snapshot', 'start conversation', 'end conversation'], 'a chat refresh answers while the snapshot is still being built');

    // Two sends keep their order: the second starts only after the first ends.
    const first = service.packet(seal('message', { memberID: 'eva', text: 'one' }));
    await tick();
    const second = service.packet(seal('message', { memberID: 'eva', text: 'two' }));
    await tick();
    assert.equal(order.filter(line => line === 'start message').length, 1, 'effects stay one at a time');
    gates.message(); await tick(); gates.message(); await Promise.all([first, second]);

    // The phone is disconnected while its snapshot is still running: the late reply is refused.
    await service.revoke(deviceID);
    gates.snapshot();
    await assert.rejects(slow, error => error.status === 401, 'a read that finishes after its phone was disconnected is not delivered');
  } finally { await rm(directory, { recursive: true, force: true }); }
}

console.log('PASS mobile sync: unchanged replies are tiny, deltas carry only changed items and order, unknown bases get the whole reply, old phones see no change, and 300 random edits rebuild exactly.');
console.log('PASS mobile reads: a chat refresh no longer waits behind a snapshot, sends stay in order, and a read outliving its pairing is refused.');
