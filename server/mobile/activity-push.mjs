// Live Activity updates for a paired phone that is not on screen (host
// contract 0.19, ADR-0329; the push path is ADR-0324's).
//
// The phone starts and updates its own Live Activity while Squad is open.
// Closed, it needs Apple's Live Activity pushes: the phone hands this
// computer the activity's push token (and, on iOS 17.2 and later, the token
// that can start one), the relay keeps them, and this module decides when to
// ask the relay for a push.
//
// A Live Activity push cannot be sealed: iOS reads its `content-state` before
// any code of ours runs. So it carries only what `member-activity.mjs`
// already limits itself to: a state, a stage from a fixed list, step counts,
// times, and a hash that stands for the member. No name, no text.
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';

/** Stands for one member on this computer; the phone computes the same value (`MemberKey`). */
export const memberKey = (computerID, memberID) => createHash('sha256').update(`${computerID}/${memberID}`).digest('hex').slice(0, 32);

const purpose = z.string().regex(/^(activity-start|activity:[a-f0-9]{32})$/);
export const activityRegistration = z.union([
  z.object({ purpose, token: z.string().regex(/^[a-f0-9]{64,400}$/), environment: z.enum(['sandbox', 'production']) }).strict(),
  // The activity ended on the phone, or Live Activities were turned off.
  z.object({ purpose, token: z.null() }).strict(),
]);

/** How long a result stays on the Lock Screen; the same numbers as the phone's `LivePlanner.keep`. */
export const KEEP_SECONDS = Object.freeze({ done: 300, failed: 1800, stopped: 60 });
const FINAL = new Set(Object.keys(KEEP_SECONDS));

/** The activity's content state, exactly the keys the phone's `LiveProgress` decodes. */
export function contentState(view) {
  return { phase: view.state, stage: view.stage,
    ...(Number.isInteger(view.stepsDone) && Number.isInteger(view.stepsTotal) ? { stepsDone: view.stepsDone, stepsTotal: view.stepsTotal } : {}),
    startedAt: Math.floor(Date.parse(view.startedAt) / 1000), ...(view.endedAt ? { endedAt: Math.floor(Date.parse(view.endedAt) / 1000) } : {}) };
}

/**
 * `relay.register(deviceID, registration)` and `relay.push(deviceID, request)`
 * reject with the API's status and code. `devices()` lists paired phones as
 * `service.status().devices` does.
 */
export function createActivityPush({ computerID, activity, devices, relay, now = Date.now, activeWindowMs = 12_000, progressEveryMs = 15_000,
  keepAliveMs = 4 * 60_000, staleAfterMs = 5 * 60_000, timers = { set: setTimeout, clear: clearTimeout }, log = () => {} }) {
  const tokens = new Map();   // deviceID → Set(purpose) the relay holds
  const sent = new Map();     // `${deviceID}/${key}` → { at, phase, turn, pending, alive, latest }
  const started = new Set();  // `${deviceID}/${turn}` push-to-start already asked
  let pausedUntil = 0, closed = false;
  const has = (deviceID, name) => tokens.get(deviceID)?.has(name) === true;
  const forget = (deviceID, name) => { tokens.get(deviceID)?.delete(name); };
  const away = device => !(device.lastSeenAt && now() - Date.parse(device.lastSeenAt) < activeWindowMs);
  const slot = (deviceID, key) => `${deviceID}/${key}`;
  function release(id) {
    const entry = sent.get(id); if (!entry) return;
    if (entry.pending) timers.clear(entry.pending);
    if (entry.alive) timers.clear(entry.alive);
    sent.delete(id);
  }
  async function push(deviceID, event, key, view, { urgent }) {
    if (closed || now() < pausedUntil) return { skipped: 'paused' };
    const final = FINAL.has(view.state), at = Math.floor(now() / 1000);
    const request = { pushID: randomUUID(), event, key, state: contentState(view), priority: urgent ? 10 : 5,
      // Nothing heard for this long and the phone says so instead of repeating the stage.
      ...(final ? { dismissAt: at + KEEP_SECONDS[view.state] } : { staleAt: at + Math.floor(staleAfterMs / 1000) }) };
    try { await relay.push(deviceID, request); return { sent: request.pushID }; }
    catch (failure) {
      const name = event === 'start' ? 'activity-start' : `activity:${key}`;
      // Apple no longer takes the token, or the relay never had it.
      if (failure.status === 410 || failure.code === 'push_not_registered') forget(deviceID, name);
      // No APNs key on this relay, or a relay without Live Activity pushes: stop asking for an hour.
      if (failure.status === 503 || failure.code === 'route_not_found') pausedUntil = now() + 3600_000;
      log(`live activity ${event} to ${deviceID.slice(0, 8)} failed: ${failure.status || ''} ${failure.code || failure.message}`);
      return { failed: failure.status || 0 };
    }
  }
  /** Keeps a followed activity from going stale while nothing changes. */
  function keepAlive(deviceID, key) {
    const id = slot(deviceID, key), entry = sent.get(id); if (!entry) return;
    if (entry.alive) timers.clear(entry.alive);
    entry.alive = timers.set(() => {
      const current = sent.get(id); if (!current?.latest || FINAL.has(current.latest.state) || !has(deviceID, `activity:${key}`)) return;
      const device = devices().find(row => row.id === deviceID);
      if (device && away(device)) { current.at = now(); void push(deviceID, 'update', key, current.latest, { urgent: false }); }
      keepAlive(deviceID, key);
    }, keepAliveMs);
    entry.alive?.unref?.();
  }
  function update(device, key, view) {
    const id = slot(device.id, key), entry = sent.get(id) || { at: 0, phase: '', turn: '' };
    sent.set(id, entry); entry.latest = view;
    const final = FINAL.has(view.state);
    if (final) {
      // The result always goes, on screen or not: ending twice is harmless,
      // and a phone that left the app a second ago would otherwise never hear.
      release(id); forget(device.id, `activity:${key}`);
      return push(device.id, 'end', key, view, { urgent: true });
    }
    if (!away(device)) { entry.phase = view.state; entry.turn = view.id; return null; }
    const urgent = entry.phase !== view.state || entry.turn !== view.id;
    const send = () => { entry.pending = null; entry.at = now(); entry.phase = entry.latest.state; entry.turn = entry.latest.id; keepAlive(device.id, key); return push(device.id, 'update', key, entry.latest, { urgent }); };
    if (urgent || now() - entry.at >= progressEveryMs) { if (entry.pending) { timers.clear(entry.pending); entry.pending = null; } return send(); }
    // A step or a stage: at most one push every few seconds, the latest wins.
    entry.pending ||= timers.set(() => { void send(); }, progressEveryMs - (now() - entry.at));
    entry.pending?.unref?.();
    return null;
  }
  function changed(view) {
    if (closed) return;
    const key = memberKey(computerID, view.memberID), final = FINAL.has(view.state);
    for (const device of devices()) {
      if (has(device.id, `activity:${key}`)) { void update(device, key, view); continue; }
      // The phone that asked, with Squad closed: start one for it, once per turn.
      const once = `${device.id}/${view.id}`;
      if (final || !view.askedBy?.includes(device.id) || !has(device.id, 'activity-start') || !away(device) || started.has(once)) continue;
      started.add(once); if (started.size > 500) started.delete(started.values().next().value);
      void push(device.id, 'start', key, view, { urgent: true });
    }
  }
  const off = activity.on(view => { try { changed(view); } catch (failure) { log(`live activity push failed: ${failure.message}`); } });
  return {
    /** `activity.register` from a phone: hand the token to the relay and remember that it holds one. */
    async register(deviceID, input) {
      const value = activityRegistration.parse(input);
      try { await relay.register(deviceID, value); }
      catch (failure) {
        if (failure.status === 503 || failure.code === 'route_not_found') pausedUntil = now() + 3600_000;
        return { registered: false, delivery: 'unavailable', reason: failure.code || failure.message };
      }
      const set = tokens.get(deviceID) || new Set(); tokens.set(deviceID, set);
      if (value.token) set.add(value.purpose); else set.delete(value.purpose);
      // A token for an activity that is already running (started by a push, or
      // by the app a moment ago): bring it up to date at once.
      const key = value.purpose.startsWith('activity:') ? value.purpose.slice('activity:'.length) : '';
      if (value.token && key) {
        const view = activity.all().find(row => memberKey(computerID, row.memberID) === key), device = devices().find(row => row.id === deviceID);
        if (view && device && (FINAL.has(view.state) || away(device))) void update(device, key, view);
      }
      return { registered: Boolean(value.token), delivery: 'relay' };
    },
    /** A phone was unpaired. */
    forgetDevice(deviceID) { tokens.delete(deviceID); for (const id of [...sent.keys()]) if (id.startsWith(`${deviceID}/`)) release(id); },
    status: () => ({ paused: now() < pausedUntil, phones: tokens.size }),
    close() { closed = true; off(); for (const id of [...sent.keys()]) release(id); },
  };
}
