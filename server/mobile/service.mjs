import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import { readPersistentJson, writePersistentJson } from '../persistent-json.mjs';
import { commandSchema, packetSchema, sealPacket, openPacket, confirmationCode, validateEndpoint } from './protocol.mjs';
import { SINCE, SYNCED, createSyncState } from './sync.mjs';
import { pushKey, pushRegistration } from './push.mjs';
import { assertWatchAllows, watchKey } from './watch.mjs';

const deviceSchema = z.object({ deviceID: z.uuid(), deviceName: z.string().trim().min(1).max(100), deviceKey: z.string().regex(/^[A-Za-z0-9+/]{43}=$/) }).strict();
const stable = value => Array.isArray(value) ? value.map(stable) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;
const digest = value => createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
// A QR's `endpoint` (with `relayToken` for the relay) is its first route;
// `routes` names the other direct routes the computer serves (ADR-0228).
const routeListSchema = z.array(z.object({ kind: z.enum(['local', 'tunnel']), endpoint: z.string() }).strict()).max(2);
const RECEIPTED = ['message', 'delegate', 'group.message', 'card.act', 'question.answer', 'marketplace.add', 'marketplace.publish', 'marketplace.unpublish', 'job.save', 'job.delete', 'job.run'];
// Commands that only read; they run alongside other phone requests (ADR-0320).
const READS = new Set(['snapshot', 'conversation', 'group.conversation', 'inbox', 'tasks', 'announcements', 'avatar', 'member.profile', 'member.skills',
  'member.runtime', 'member.runtime.models', 'marketplace.home', 'marketplace.list', 'marketplace.listing', 'marketplace.requests', 'marketplace.mine', 'marketplace.publish.context']);
// A receipt lives from accepted to answered (ADR-0211, ADR-0294). A receipt
// older than this, or past the store's limit (oldest first), is pruned on the
// next write.
const RECEIPT_MS = 30 * 24 * 60 * 60 * 1000;
// What a failed command may do on Retry (ADR-0294 amendment). These are safe
// to run again with the same request id: each one finds the work its first
// attempt recorded (the queue's clientRequestId, the assignment's request key,
// the add card's id) or is a delete. Any other command runs again only when
// it failed before its first effect (`effects.begin()` was never called);
// otherwise its outcome is unknown and only a new message sends it again.
const SAFE_TO_RERUN = new Set(['message', 'delegate', 'marketplace.add', 'marketplace.unpublish']);
const UNKNOWN_OUTCOME = 'It may have partly happened. Check on your computer before you send it again.';
const unknownReply = error => ({ ok: false, outcome: 'unknown', error: `${String(error || 'This didn’t finish on your computer.').replace(/[.\s]*$/, '.')} ${UNKNOWN_OUTCOME}` });
const MAILBOX_AGE_S = 24 * 3600;
const deny = () => Object.assign(Error('This device is not connected. Pair it again in Squad.'), { status: 401 });

/** Owner-scoped device credentials. No native OS grants or general API proxy. */
export async function createMobileService({ directory, computerName, assertCurrent, execute, routes = async () => undefined, beforeApprove = async () => {}, afterRevoke = async () => {}, afterApprove = async () => {}, afterPushToken = async () => ({ delivery: 'unavailable' }), now = Date.now, receiptLimit = 10_000 }) {
  const file = join(directory, 'mobile-devices.json');
  const initial = { version: 1, computerID: randomUUID(), devices: {}, receipts: {} };
  let state = await readPersistentJson(file, initial);
  if (state.version !== 1 || !state.computerID || !state.devices || !state.receipts) throw Error('The paired-device store is unreadable. Existing data was preserved.');
  if (state === initial) await writePersistentJson(file, state);
  let offer = null, claim = null, approved = false, rejected = false, chain = Promise.resolve(), waiting = 0;
  // What each phone was last sent, as fingerprints only (contract 0.15, ADR-0320).
  const sync = createSyncState();
  const freshOffer = () => offer && offer.expiresAt > now() / 1000;
  const serial = fn => { const result = chain.then(fn); chain = result.catch(() => {}); return result; };
  async function save(next) { await writePersistentJson(file, next); state = next; }
  /** Receipts still worth replaying, leaving room for one more. */
  function liveReceipts(receipts) {
    const cutoff = now() - RECEIPT_MS;
    const live = Object.entries(receipts).filter(([, receipt]) => Date.parse(receipt.acceptedAt) >= cutoff)
      .sort(([, a], [, b]) => Date.parse(a.acceptedAt) - Date.parse(b.acceptedAt));
    return Object.fromEntries(live.slice(Math.max(0, live.length - (receiptLimit - 1))));
  }
  const withoutDevice = (receipts, deviceID) => Object.fromEntries(Object.entries(receipts).filter(([id]) => !id.startsWith(`${deviceID}:`)));

  // When each phone last reached this computer and how. Held in memory and
  // written to its own small file at most once a minute per phone, so a
  // restart (an update, a reinstall) does not reset every phone to "not
  // seen" while it is in fact connected.
  const presenceFile = join(directory, 'mobile-presence.json');
  const PRESENCE_WRITE_MS = 60_000;
  const lastSeen = new Map();
  const persisted = new Map();
  const savedPresence = await readPersistentJson(presenceFile, {}).catch(() => ({}));
  for (const [id, seen] of Object.entries(savedPresence && typeof savedPresence === 'object' ? savedPresence : {})) {
    if (state.devices[id] && typeof seen?.at === 'string' && Number.isFinite(Date.parse(seen.at))) {
      const entry = { at: seen.at, via: ['relay', 'icloud'].includes(seen.via) ? seen.via : 'local' };
      lastSeen.set(id, entry); persisted.set(id, entry);
    }
  }
  function notePresence(id, via) {
    const entry = { at: new Date(now()).toISOString(), via: ['relay', 'icloud'].includes(via) ? via : 'local' };
    lastSeen.set(id, entry);
    const before = persisted.get(id);
    if (before && before.via === entry.via && Date.parse(entry.at) - Date.parse(before.at) < PRESENCE_WRITE_MS) return;
    persisted.set(id, entry);
    const snapshot = Object.fromEntries([...lastSeen].filter(([key]) => state.devices[key]));
    serial(() => writePersistentJson(presenceFile, snapshot)).catch(() => {});
  }
  /**
   * Opens a paired device's packet with the phone's own key or, failing
   * that, with its Watch key (contract 0.20, ADR-0330). Throws when neither
   * opens it.
   */
  function openDevice(packet, device) {
    const own = Buffer.from(device.key, 'base64');
    try { return { key: own, watch: false, command: commandSchema.parse(openPacket(packet, own)) }; }
    catch {
      const key = watchKey(own);
      return { key, watch: true, command: commandSchema.parse(openPacket(packet, key)) };
    }
  }
  /** The paired device behind a read-only command, or null for anything else. */
  function readable(input) {
    try {
      const packet = packetSchema.parse(input), device = packet.kind === 'device' && packet.computerID === state.computerID ? state.devices[packet.peerID] : null;
      if (!device) return null;
      return READS.has(openDevice(packet, device).command.command) ? { peerID: packet.peerID, key: device.key } : null;
    } catch { return null; }
  }
  async function handle(input, via) {
    const packet = packetSchema.parse(input);
    if (packet.computerID !== state.computerID) throw deny();
    const device = packet.kind === 'device' ? state.devices[packet.peerID] : null;
    let key = packet.kind === 'pair'
      ? freshOffer() && packet.peerID === offer.pairingID && Buffer.from(offer.secret, 'base64')
      : device && Buffer.from(device.key, 'base64');
    if (!key) throw deny();
    let command, watch = false;
    try {
      if (device) ({ key, watch, command } = openDevice(packet, device));
      else command = commandSchema.parse(openPacket(packet, key));
    } catch { throw deny(); }
    // A Watch asking is not the phone on screen: it must not hold back the
    // phone's notifications (ADR-0324's 12 s rule), so only the phone's own
    // packets count as the phone being here.
    if (device && !watch) notePresence(packet.peerID, via);
    const respond = body => sealPacket(body, key, { kind: packet.kind, computerID: packet.computerID, peerID: packet.peerID, requestID: packet.requestID });
    try {
      // Mail left in the relay may be a day old; it must say so in its sealed
      // body, and only a message may (ADR-0300). Receipts last 30 days, so a
      // replay inside the day is answered from its receipt.
      const deferred = via === 'mailbox' && command.deferred === true && ['message', 'group.message'].includes(command.command);
      const age = now() / 1000 - command.issuedAt;
      if (age < -120 || age > (deferred ? MAILBOX_AGE_S : 120)) throw Error(deferred ? 'This message waited more than a day, so it was not run.' : 'Your phone’s clock is out of sync. Set its time automatically and retry.');
      await assertCurrent();
      let { parameters } = command;
      if (watch) assertWatchAllows(command.command, parameters);
      if (packet.kind === 'pair') {
        if (command.command === 'pair.claim') {
          const next = deviceSchema.parse(parameters);
          if (claim && digest(next) !== digest(claim)) throw Error('This code was already scanned by another device. Generate a new code.');
          if (rejected) throw Error('This connection was declined. Generate a new code.');
          claim ||= next;
        } else if (command.command !== 'pair.status') throw Error('Approve this phone on your computer first.');
        if (!claim || parameters.deviceID !== claim.deviceID) throw deny();
        return respond({ ok: true, data: { state: approved ? 'approved' : rejected ? 'rejected' : 'pending' } });
      }
      if (command.command === 'device.disconnect') {
        const next = structuredClone(state); delete next.devices[packet.peerID]; next.receipts = withoutDevice(next.receipts, packet.peerID); await save(next); lastSeen.delete(packet.peerID); sync.forget(packet.peerID);
        await afterRevoke(packet.peerID);
        return respond({ ok: true, data: { removed: true } });
      }
      // The phone's Apple push token (contract 0.18, ADR-0324). Kept on its
      // device record; the relay gets it so the computer can ask for pushes.
      if (command.command === 'push.register') {
        const value = pushRegistration.parse(parameters);
        await writePushToken(packet.peerID, value.token ? value : null);
        const delivery = await afterPushToken(packet.peerID).catch(() => ({ delivery: 'unavailable' }));
        return respond({ ok: true, data: { registered: Boolean(value.token), ...delivery } });
      }
      if (!['snapshot', 'conversation', 'message', 'queue.resume', 'delegate', 'tasks', 'announcements', 'announcement.act', 'avatar', 'group.conversation', 'group.message', 'card.act', 'question.answer', 'inbox', 'feedback.send', 'member.voice', 'member.profile', 'member.update', 'member.skills', 'member.avatar.set', 'member.runtime', 'member.runtime.models', 'member.runtime.set', 'marketplace.home', 'marketplace.list', 'marketplace.listing', 'marketplace.requests', 'marketplace.add', 'marketplace.publish.context', 'marketplace.publish.preview', 'marketplace.publish', 'marketplace.mine', 'marketplace.unpublish', 'onboarding.link', 'activity.register', 'jobs', 'job.preview', 'job.save', 'job.delete', 'job.run', 'attachment.begin', 'attachment.chunk', 'attachment.finish'].includes(command.command)) throw Error('This action is unavailable from a phone.');
      const meta = { deviceID: packet.peerID, requestID: packet.requestID, ...(watch ? { watch: true } : {}) };
      // A phone that knows this computer syncs (contract 0.15, ADR-0320) says
      // which reply it holds; the command itself never sees `since`.
      let since;
      if (SYNCED[command.command] && parameters && 'since' in parameters) {
        ({ since, ...parameters } = parameters);
        since = z.string().regex(SINCE).parse(since);
      }
      const answer = data => since === undefined ? data : sync.reply({ deviceID: packet.peerID, command: command.command, parameters, since, data });
      if (command.command === 'snapshot') {
        // Routes travel only inside this device's authenticated reply (ADR-0228).
        const data = await execute(command.command, parameters, meta);
        const advertised = await routes(packet.peerID);
        // The Watch gets whole replies: `sync` is not offered to it.
        const capabilities = Array.isArray(data?.capabilities) ? { capabilities: [...data.capabilities, ...(watch ? [] : ['sync'])] } : {};
        return respond({ ok: true, data: answer({ ...data, ...capabilities, ...(advertised?.length ? { routes: advertised } : {}) }) });
      }
      // Anything with an effect is receipt-protected (contract 0.4 adds a
      // group post and a card decision).
      if (!RECEIPTED.includes(command.command)) return respond({ ok: true, data: answer(await execute(command.command, parameters, meta)) });
      const receiptID = `${packet.peerID}:${packet.requestID}`, hash = digest({ command: command.command, parameters });
      const previous = state.receipts[receiptID];
      if (previous) {
        if (previous.hash !== hash) throw Error('This receipt belongs to a different message.');
        // Accepted with no answer: the computer stopped mid-command. A command
        // that finds its own first attempt runs again (ADR-0300).
        if (!previous.reply && !SAFE_TO_RERUN.has(command.command)) return respond({ ok: false, outcome: 'unknown', error: 'Delivery was interrupted and is unconfirmed. Check the conversation on your computer before sending another copy.' });
        if (previous.reply) return respond(previous.reply);
      }
      const accepted = structuredClone(state);
      accepted.receipts = liveReceipts(accepted.receipts);
      accepted.receipts[receiptID] = { hash, acceptedAt: previous?.acceptedAt || new Date(now()).toISOString() };
      await save(accepted);
      let data, started = false;
      const effects = { begin: () => { started = true; }, refused: () => { started = false; } };
      try {
        data = await execute(command.command, parameters, { ...meta, effects });
      } catch (failure) {
        const failed = structuredClone(state);
        if (SAFE_TO_RERUN.has(command.command) || !started) {
          // Nothing happened, or running it again finds what did: Retry runs it.
          delete failed.receipts[receiptID];
          await save(failed).catch(() => {});
          throw failure;
        }
        // Part of it may have happened: Retry must not repeat it unseen.
        const reply = unknownReply(failure instanceof z.ZodError ? '' : failure?.message);
        failed.receipts[receiptID].reply = reply;
        await save(failed).catch(() => {});
        return respond(reply);
      }
      const completed = structuredClone(state), reply = { ok: true, data };
      completed.receipts[receiptID].reply = reply;
      await save(completed);
      return respond(reply);
    } catch (failure) { return respond({ ok: false, error: failure instanceof z.ZodError ? 'This request is invalid. Update the Squad iOS app and retry.' : failure.message }); }
  }

  // Called inside `handle`, which already runs in `serial`.
  async function writePushToken(deviceID, value) {
    if (!state.devices[deviceID]) return;
    const current = state.devices[deviceID].push;
    if (value ? current?.token === value.token && current?.environment === value.environment : !current) return;
    const next = structuredClone(state);
    if (value) next.devices[deviceID].push = { token: value.token, environment: value.environment, registeredAt: new Date(now()).toISOString() };
    else delete next.devices[deviceID].push;
    await save(next);
  }
  const savePushToken = (deviceID, value) => serial(() => writePushToken(deviceID, value));

  return {
    computerID: state.computerID,
    /** The push token a phone registered, or undefined (ADR-0324). */
    pushTarget: deviceID => { const value = state.devices[deviceID]?.push; return value ? { token: value.token, environment: value.environment } : undefined; },
    pushTargets: () => Object.entries(state.devices).filter(([, device]) => device.push).map(([deviceID, device]) => ({ deviceID, token: device.push.token, environment: device.push.environment })),
    /** The key a phone's notifications are sealed with, derived from its device key. */
    pushKeyFor: deviceID => state.devices[deviceID] ? pushKey(state.devices[deviceID].key) : null,
    savePushToken,
    // Pending route/presence writes can outlive the request that queued them.
    flush: () => chain,
    status: () => ({ computerID: state.computerID, computerName, devices: Object.entries(state.devices).map(([id, device]) => ({ id, name: device.name, pairedAt: device.pairedAt, ...(lastSeen.has(id) ? { lastSeenAt: lastSeen.get(id).at, lastSeenVia: lastSeen.get(id).via } : {}) })),
      pending: freshOffer() && claim && !approved && !rejected ? { pairingID: offer.pairingID, deviceName: claim.deviceName, code: confirmationCode(offer, claim.deviceID, claim.deviceKey), expiresAt: offer.expiresAt } : null }),
    createOffer: endpoint => serial(async () => {
      await assertCurrent();
      if (Object.keys(state.devices).length >= 20) throw Error('Disconnect a phone before pairing another one.');
      const metadata = { computerID: state.computerID, pairingID: randomUUID(), expiresAt: now() / 1000 + 600 };
      const transport = typeof endpoint === 'function' ? await endpoint(metadata) : { endpoint };
      const relayToken = transport.relayToken === undefined ? undefined : z.string().regex(/^[a-f0-9]{64}$/).parse(transport.relayToken);
      const routes = transport.routes === undefined ? undefined : routeListSchema.parse(transport.routes).map(route => ({ ...route, endpoint: validateEndpoint(route.endpoint) }));
      offer = { version: 1, ...metadata, computerName, endpoint: validateEndpoint(transport.endpoint), secret: randomBytes(32).toString('base64'), ...(relayToken ? { relayToken } : {}), ...(routes?.length ? { routes } : {}) };
      claim = null; approved = false; rejected = false;
      return { ...offer };
    }),
    approve: (pairingID, code) => serial(async () => {
      await assertCurrent();
      if (!freshOffer() || offer.pairingID !== pairingID || !claim || rejected || approved) throw Error('Generate a new pairing code.');
      const expected = Buffer.from(confirmationCode(offer, claim.deviceID, claim.deviceKey)), supplied = Buffer.from(String(code));
      if (supplied.length !== expected.length || !timingSafeEqual(expected, supplied)) throw Error('The confirmation code does not match.');
      await beforeApprove({ pairingID, deviceID: claim.deviceID, relay: Boolean(offer.relayToken) });
      const next = structuredClone(state);
      next.devices[claim.deviceID] = { name: claim.deviceName, key: claim.deviceKey, pairedAt: new Date(now()).toISOString() };
      await save(next); approved = true;
      await afterApprove(claim.deviceID);
      return { approved: true };
    }),
    reject: () => serial(async () => { rejected = true; }),
    /** Standing relay routes per approved device, scoped to one relay room. */
    relayGrant: (deviceID, roomID) => { const grant = state.devices[deviceID]?.relayGrant; return grant?.roomID === roomID ? grant.token : undefined; },
    /** The grant a phone holds from the last relay room, whether or not it is connected now. */
    lastRelayGrant: deviceID => state.devices[deviceID]?.relayGrant,
    relayGrants: roomID => Object.entries(state.devices).map(([deviceID, device]) => ({ deviceID, token: device.relayGrant?.roomID === roomID ? device.relayGrant.token : undefined })),
    saveRelayGrants: (roomID, grants) => serial(async () => {
      const next = structuredClone(state);
      for (const { deviceID, token } of grants) if (next.devices[deviceID]) next.devices[deviceID].relayGrant = { roomID, token: z.string().regex(/^[a-f0-9]{64}$/).parse(token) };
      await save(next);
    }),
    revoke: deviceID => serial(async () => {
      await assertCurrent();
      const next = structuredClone(state); delete next.devices[deviceID]; next.receipts = withoutDevice(next.receipts, deviceID); await save(next); lastSeen.delete(deviceID); sync.forget(deviceID);
      await afterRevoke(deviceID);
      if (claim?.deviceID === deviceID) { offer = null; claim = null; }
      return { removed: true };
    }),
    packet: (input, via = 'local') => {
      if (waiting >= 16) return Promise.reject(Object.assign(Error('Try again in a moment.'), { status: 429 }));
      waiting++;
      // A read from a paired phone does not wait behind another phone
      // request: a chat refresh used to queue behind a whole snapshot
      // (ADR-0320). Everything else keeps its turn in line. A read that
      // finishes after its phone was disconnected is refused, as it would
      // have been in line.
      const read = readable(input);
      const work = read
        ? handle(input, via).then(reply => { if (state.devices[read.peerID]?.key !== read.key) throw deny(); return reply; })
        : serial(() => handle(input, via));
      return work.finally(() => waiting--);
    },
  };
}
