// Notifications for paired phones (host contract 0.18, ADR-0324).
//
// When a member asks permission, waits on the person, or finishes a reply a
// phone asked for, and that phone has not reached this computer in the last
// few seconds (it is not open on screen), the computer asks the Squad API to
// push to it. Everything the person reads is sealed here with a key derived
// from that phone's pairing key; the Squad API and Apple see fixed words
// ("A member is asking for permission."), opaque ids and ciphertext.
import { createCipheriv, createHash, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';

/** The phone's notification key: HKDF-SHA256 of its device key. */
export function pushKey(deviceKey) {
  const ikm = Buffer.isBuffer(deviceKey) ? deviceKey : Buffer.from(String(deviceKey), 'base64');
  if (ikm.length !== 32) throw Error('Invalid mobile key.');
  return Buffer.from(hkdfSync('sha256', ikm, Buffer.alloc(0), Buffer.from('autohand-squad.mobile/1/push'), 32));
}
const aad = (computerID, pushID) => Buffer.from(`autohand-squad.push/1/${computerID}/${pushID}`);
/** AES-256-GCM, base64(nonce ‖ ciphertext ‖ tag), as `MobilePacket.sealed`. */
export function sealPush(body, key, { computerID, pushID }) {
  const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(aad(computerID, pushID));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(body), 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, ciphertext, cipher.getAuthTag()]).toString('base64');
}
/** One thread per member on the lock screen, without naming the member to Apple. */
export const threadKey = (computerID, memberID) => createHash('sha256').update(`${computerID}/${memberID}`).digest('hex').slice(0, 32);

const clip = (text, limit) => { const value = String(text || '').replace(/\s+/g, ' ').trim(); return value.length > limit ? `${value.slice(0, limit - 1)}…` : value; };
/** What a member asks to do, in the words a lock screen can hold. */
export function toolPhrase(tool) {
  const name = String(tool || '').toLowerCase();
  if (/(shell|bash|command|exec|terminal|run)/.test(name)) return 'Asks to run a command';
  if (/(write|edit|patch|create|delete|move|rename|file)/.test(name)) return 'Asks to change files';
  if (/(fetch|web|http|browse|search)/.test(name)) return 'Asks to use the web';
  if (/(computer|screen|click|mouse|keyboard)/.test(name)) return 'Asks to use the computer';
  return name ? `Asks to use ${clip(tool, 40)}` : 'Asks for permission';
}

export const pushRegistration = z.union([
  z.object({ token: z.string().regex(/^[a-f0-9]{64,200}$/), environment: z.enum(['sandbox', 'production']) }).strict(),
  // Notifications turned off on the phone.
  z.object({ token: z.null() }).strict(),
]);

/**
 * Listens to the bridge's events and pushes to phones that are away.
 * `deliver(deviceID, request)` sends one request through the relay and
 * resolves, or rejects with the API's status (410 forgets the token, 503
 * pauses pushing for an hour).
 */
export function createPushNotifier({ service, events, deliver, memberName = async () => '', cards = null, now = Date.now, activeWindowMs = 12_000, log = () => {} }) {
  const announced = new Set(), awaiting = new Map(), timers = new Set();
  let pausedUntil = 0, closed = false;
  const remember = id => { announced.add(id); if (announced.size > 2000) announced.delete(announced.values().next().value); };
  /** Phones with a token that have not reached this computer just now. */
  function away(only = null) {
    const status = service.status();
    return status.devices.filter(device => (!only || device.id === only) && service.pushTarget(device.id)
      && !(device.lastSeenAt && now() - Date.parse(device.lastSeenAt) < activeWindowMs));
  }
  async function push(deviceID, { kind, memberID, cardID, title, subtitle = '', body }) {
    if (closed || now() < pausedUntil) return { skipped: 'paused' };
    const key = service.pushKeyFor(deviceID); if (!key) return { skipped: 'unpaired' };
    const pushID = randomUUID(), computerID = service.computerID;
    const sealed = sealPush({ kind, memberID, ...(cardID ? { cardID } : {}), title: clip(title, 80), ...(subtitle ? { subtitle: clip(subtitle, 80) } : {}), body: clip(body, 600) }, key, { computerID, pushID });
    const request = { kind, pushID, ...(cardID ? { cardID } : {}), thread: threadKey(computerID, memberID), sealed };
    try { await deliver(deviceID, request); return { sent: pushID }; }
    catch (failure) {
      if (failure.status === 410) await service.savePushToken(deviceID, null).catch(() => {});
      // No APNs key on this relay, or a relay without pushes: stop asking.
      if (failure.status === 503 || failure.code === 'route_not_found') pausedUntil = now() + 3600_000;
      log(`push to ${deviceID.slice(0, 8)} failed: ${failure.status || ''} ${failure.code || failure.message}`);
      return { failed: failure.status || 0 };
    }
  }
  const handlers = {
    'permission.pending': async event => {
      const cardID = `permission:${event.requestId}`;
      if (!event.requestId || announced.has(cardID)) return; remember(cardID);
      const name = await memberName(event.memberId).catch(() => '') || 'A member';
      // The card the phone answers keeps the member's name (cards.mjs).
      if (cards && !cards.get(cardID)) await cards.set(cardID, { kind: 'permission', state: 'seen', runId: event.runId, memberId: event.memberId, title: `${name} asks to use ${event.tool}`, detail: event.description }).catch(() => {});
      await Promise.all(away().map(device => push(device.id, { kind: 'permission', memberID: event.memberId, cardID, title: name, subtitle: toolPhrase(event.tool), body: event.description || event.tool })));
    },
    'question.pending': async event => {
      if (!event.requestId || announced.has(event.requestId)) return; remember(event.requestId);
      const name = await memberName(event.memberId).catch(() => '') || 'A member';
      await Promise.all(away().map(device => push(device.id, { kind: 'question', memberID: event.memberId, title: name, subtitle: 'Is waiting for you', body: event.question })));
    },
    // A reply the phone asked for, finished while the phone is away.
    'chat.finished': event => replied(event, 0),
    'run.finished': event => replied(event, 1500),
  };
  function replied(event, delay) {
    const waiting = awaiting.get(event.memberId); if (!waiting?.size) return;
    const finish = async () => {
      const devices = awaiting.get(event.memberId); if (!devices?.size) return;
      awaiting.delete(event.memberId);
      const name = await memberName(event.memberId).catch(() => '') || 'A member';
      const failed = ['failed', 'error', 'stopped'].includes(event.status);
      const body = failed ? 'The reply stopped. Open Squad to see why.' : clip(event.preview, 300) || 'Open Squad to read it.';
      await Promise.all([...devices].filter(id => away(id).length).map(id => push(id, { kind: 'reply', memberID: event.memberId, title: name, subtitle: failed ? 'Reply stopped' : 'Replied', body })));
    };
    // run.finished carries no text; give chat.finished a moment to bring it.
    if (!delay) return finish();
    const timer = setTimeout(() => { timers.delete(timer); void finish().catch(() => {}); }, delay); timer.unref?.(); timers.add(timer);
  }
  const listeners = Object.entries(handlers).map(([name, handler]) => {
    const listener = event => { void Promise.resolve(handler(event)).catch(failure => log(`push for ${name} failed: ${failure.message}`)); };
    events.on(name, listener); return [name, listener];
  });
  return {
    /** The phone sent a message to this member: tell it when the reply is done. */
    awaitReply(deviceID, memberID) {
      if (!deviceID || !memberID || !service.pushTarget(deviceID)) return;
      const set = awaiting.get(memberID) || new Set(); set.add(deviceID); awaiting.set(memberID, set);
    },
    /**
     * A scheduled job finished (scheduled-jobs lane, ADR-0326,
     * `server/routines/finished-hook.mjs`): every away phone hears about it,
     * as a reply notification that opens the member's chat.
     */
    async jobFinished(job) {
      if (!job?.memberId || !job.runId || announced.has(`job:${job.runId}`)) return;
      remember(`job:${job.runId}`);
      const failed = job.status !== 'completed';
      const late = job.lateMinutes > 0 ? `Ran ${job.lateMinutes} min late · ` : '';
      const body = late + (failed ? (clip(job.reason, 200) || 'The job stopped. Open Squad to see why.') : clip(job.preview, 300) || 'Open Squad to read it.');
      await Promise.all(away().map(device => push(device.id, { kind: 'reply', memberID: job.memberId, title: `${job.memberName || 'A member'} · ${clip(job.title, 60) || 'Scheduled job'}`, subtitle: failed ? 'Job stopped' : 'Job finished', body })));
    },
    push,
    status: () => ({ paused: now() < pausedUntil }),
    close() { closed = true; for (const [name, listener] of listeners) events.off(name, listener); for (const timer of timers) clearTimeout(timer); },
  };
}
