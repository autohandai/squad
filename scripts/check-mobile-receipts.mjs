// ADR-0294: a phone command's receipt is accepted, then answered or failed.
// A failure is not kept, so the phone's Retry runs it again with the real
// error; only a crash between accepted and answered reads as interrupted.
// Receipts expire after 30 days, go with their phone, and never fill up.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { createMobileService } from '../server/mobile/service.mjs';
import { sealPacket, openPacket } from '../server/mobile/protocol.mjs';

const DAY = 24 * 60 * 60 * 1000;
const directory = await mkdtemp(join(tmpdir(), 'squad-mobile-receipts-'));
try {
  let clock = Date.now(), failNext = '', executions = 0;
  const options = {
    directory, computerName: 'Fixture Mac', assertCurrent: async () => {}, now: () => clock, receiptLimit: 5,
    execute: async (command, parameters) => {
      executions++;
      if (failNext) { const message = failNext; failNext = ''; throw Error(message); }
      return { command, text: parameters.text };
    },
  };
  const service = await createMobileService(options);
  const offer = await service.createOffer('http://127.0.0.1:29323');
  const key = randomBytes(32), deviceID = randomUUID(), pairingKey = Buffer.from(offer.secret, 'base64');
  const call = (target, kind, peerID, secret, command, parameters = {}, requestID = randomUUID()) =>
    target.packet(sealPacket({ issuedAt: clock / 1000, command, parameters }, secret, { kind, peerID, computerID: offer.computerID, requestID }, 'request'))
      .then(response => openPacket(response, secret, 'response'));
  await call(service, 'pair', offer.pairingID, pairingKey, 'pair.claim', { deviceID, deviceName: 'Fixture iPhone', deviceKey: key.toString('base64') });
  await service.approve(offer.pairingID, service.status().pending.code);
  const send = (text, requestID, target = service) => call(target, 'device', deviceID, key, 'message', { text }, requestID);
  const stored = async () => JSON.parse(await readFile(join(directory, 'mobile-devices.json'), 'utf8')).receipts;

  // 1. A failure is reported as itself, and Retry runs the command again.
  const failing = randomUUID();
  failNext = 'Eva is busy updating. Try again in a moment.';
  const first = await send('Hello', failing);
  assert.equal(first.ok, false);
  assert.equal(first.error, 'Eva is busy updating. Try again in a moment.');
  assert.equal((await stored())[`${deviceID}:${failing}`], undefined, 'a failed command keeps no receipt');
  const retried = await send('Hello', failing);
  assert.equal(retried.ok, true, `a retry after a failure runs again, not "Delivery was interrupted": ${retried.error}`);
  assert.equal(executions, 2);
  assert.deepEqual(await send('Hello', failing), retried, 'and once answered, a retry replays the answer');
  assert.equal(executions, 2);

  // 2. A crash between accepted and answered (ADR-0211, ADR-0300). A command
  // that finds its own first attempt (the queue dedupes a message on its
  // request id) runs again, so a restart neither loses nor repeats it; any
  // other command's outcome is unknown.
  const file = join(directory, 'mobile-devices.json');
  const { createHash } = await import('node:crypto');
  const stable = value => Array.isArray(value) ? value.map(stable) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(name => [name, stable(value[name])])) : value;
  const seedCrash = async (command, parameters) => {
    const id = randomUUID(), saved = JSON.parse(await readFile(file, 'utf8'));
    saved.receipts[`${deviceID}:${id}`] = { hash: createHash('sha256').update(JSON.stringify(stable({ command, parameters }))).digest('hex'), acceptedAt: new Date(clock).toISOString() };
    await writeFile(file, JSON.stringify(saved));
    return id;
  };
  const crashed = await seedCrash('message', { text: 'Lost' });
  let restarted = await createMobileService(options);
  const beforeCrashRetry = executions;
  const rerun = await send('Lost', crashed, restarted);
  assert.equal(rerun.ok, true, `a message accepted before a restart runs when the phone asks again: ${rerun.error}`);
  assert.equal(executions, beforeCrashRetry + 1);
  assert.deepEqual(await send('Lost', crashed, restarted), rerun, 'and once answered it replays');
  assert.equal(executions, beforeCrashRetry + 1, 'without running a second time');
  const other = await send('Something else', crashed, restarted);
  assert.equal(other.ok, false);
  assert.match(other.error, /different message/, 'a rerun never takes different words');
  const post = await seedCrash('group.message', { text: 'Lost' });
  restarted = await createMobileService(options);
  const interrupted = await call(restarted, 'device', deviceID, key, 'group.message', { text: 'Lost' }, post);
  assert.equal(interrupted.ok, false);
  assert.match(interrupted.error, /Delivery was interrupted/);
  assert.equal(interrupted.outcome, 'unknown', 'a crash mid-command that can repeat its effect is an unknown outcome');

  // 3. The store never fills: past the limit the oldest receipts go.
  for (let index = 0; index < 8; index++) { clock += 1000; assert.equal((await send(`n${index}`, randomUUID(), restarted)).ok, true, `receipted command ${index} past the limit still runs`); }
  assert.ok(Object.keys(await stored()).length <= 5, 'the receipt store keeps at most its limit');

  // 4. Receipts expire after 30 days.
  const kept = randomUUID();
  await send('Kept', kept, restarted);
  clock += 31 * DAY;
  await send('Later', randomUUID(), restarted);
  const after = await stored();
  assert.equal(after[`${deviceID}:${kept}`], undefined, 'a receipt older than 30 days is pruned on the next write');
  assert.equal(Object.keys(after).length, 1);

  // 6. A throw after part of the effect (ADR-0294 amendment): Retry never
  // repeats it unseen. The fake execute plays each command's real shape.
  let plan = {};
  const shaped = await createMobileService({ ...options, execute: async (command, parameters, { effects }) => {
    executions++;
    const step = plan[command];
    if (step === 'after') { effects.begin(); throw Error('The bridge stopped answering.'); }
    if (step === 'before') throw Error('This group chat is no longer on the computer.');
    if (step === 'refused') { effects.begin(); effects.refused(); throw Error('This listing changed since you opened it.'); }
    return { command };
  } });
  const run = (command, parameters, requestID = randomUUID()) => call(shaped, 'device', deviceID, key, command, parameters, requestID);
  for (const command of ['group.message', 'marketplace.publish', 'card.act']) {
    plan = { [command]: 'after' };
    const id = randomUUID(), before = executions;
    const first = await run(command, { text: 'Ship it' }, id);
    assert.equal(first.ok, false);
    assert.equal(first.outcome, 'unknown', `${command}: a throw after its first effect is an unknown outcome`);
    assert.match(first.error, /The bridge stopped answering\. It may have partly happened\. Check on your computer/);
    plan = {};
    assert.deepEqual(await run(command, { text: 'Ship it' }, id), first, `${command}: Retry replays the unknown outcome`);
    assert.equal(executions, before + 1, `${command}: and does not run it again`);
  }
  plan = { 'group.message': 'before' };
  const early = randomUUID();
  assert.equal((await run('group.message', { text: 'Hi' }, early)).outcome, undefined, 'a failure before any effect is a plain failure');
  plan = {};
  assert.equal((await run('group.message', { text: 'Hi' }, early)).ok, true, 'which Retry runs again');
  plan = { 'marketplace.publish': 'refused' };
  const clash = randomUUID();
  assert.equal((await run('marketplace.publish', { memberID: 'eva' }, clash)).outcome, undefined, 'a refusal from the marketplace changed nothing');
  plan = {};
  assert.equal((await run('marketplace.publish', { memberID: 'eva' }, clash)).ok, true, 'so Retry publishes');
  for (const command of ['delegate', 'marketplace.add']) {
    plan = { [command]: 'after' };
    const id = randomUUID();
    assert.equal((await run(command, { title: 'T' }, id)).outcome, undefined, `${command} finds its own first attempt, so a failure stays retryable`);
    plan = {};
    assert.equal((await run(command, { title: 'T' }, id)).ok, true);
  }

  // 7. marketplace.add, the real handler: a throw after its card was made
  // (here the change event) and a Retry leave one request, not a reset one.
  {
    const { createPhoneMarketplace } = await import('../server/mobile/marketplace.mjs');
    const stored = new Map(); let sets = 0, failEmit = true;
    const cards = { get: (id) => stored.get(id) || null, set: async (id, entry) => { sets++; stored.set(id, entry); return entry; }, entries: () => [...stored.entries()].map(([id, entry]) => ({ id, ...entry })) };
    const market = createPhoneMarketplace({ cards, bridge: { get: async () => ({ agent: { id: 'abcdefabcdef', name: 'Scout', version: 2, contentHash: 'h' } }) },
      emit: () => { if (failEmit) { failEmit = false; throw Error('event bus down'); } } });
    const ctx = { deviceID, requestID: 'req-1' };
    await assert.rejects(market.execute('marketplace.add', { id: 'abcdefabcdef' }, ctx), /event bus down/);
    stored.set(`marketplace:${deviceID}:req-1`, { ...stored.get(`marketplace:${deviceID}:req-1`), state: 'added', desktopApplied: true });
    const again = await market.execute('marketplace.add', { id: 'abcdefabcdef' }, ctx);
    assert.equal(sets, 1, 'Retry does not write the card again');
    assert.equal(again.request.state, 'added', 'and does not reset an add the window already made');
  }

  // 5. Disconnecting a phone removes its receipts.
  await restarted.revoke(deviceID);
  assert.deepEqual(await stored(), {}, 'revoking a phone removes its receipts');

  console.log('PASS phone receipts: a failure before any effect retries with its real error, a throw after part of it is an unknown outcome Retry never repeats (group post, publish, card), idempotent commands (message, delegate, add) re-run safely, a crash re-runs a message and leaves a group post unknown, receipts expire after 30 days, never fill the store, and go with their phone.');
} finally { await rm(directory, { recursive: true, force: true }); }
