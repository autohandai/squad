// One window saves the conversations; the others hand theirs over (ADR-0310).
//
// Every window used to save the whole history from the revision it last read,
// so two windows of one profile (Quick Chat is one) made a 409 out of every
// message, and the loser stopped saving until it was reloaded. Now the windows
// elect one. The others send it what changed here since they were last in step,
// and are told when the bridge has it. A window that takes over first puts its
// own changes on top of what the bridge has. What it can't settle (a window
// outside this profile) still ends as before, with the draft kept (ADR-0309).
//
// No React and no DOM: scripts/check-one-saver.mjs runs it in Node.
import { SHARED_CONVERSATION_STATE } from './shared-conversations.js';

const TERMINAL = new Set(['complete', 'error', 'stopped']);
const time = value => { const at = Date.parse(value); return Number.isFinite(at) ? at : NaN; };
const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
const list = value => (Array.isArray(value) ? value : []);

// --- What changed here, and putting it on another copy ---------------------------

/**
 * Changes from `base` to `current`, by member and message id. Only members
 * present in `current` count: a missing member is a roster that has not loaded,
 * not a deleted conversation. A message without an id can only be added.
 */
export function diffConversations(base = {}, current = {}) {
  const upserts = [], removed = [];
  for (const [memberId, messages] of Object.entries(current)) {
    if (messages === base[memberId]) continue;
    const before = list(base[memberId]);
    const known = new Map(before.filter(message => message?.id).map(message => [message.id, message]));
    const unnamed = new Set(before.filter(message => !message?.id).map(message => JSON.stringify(message)));
    const here = new Set();
    for (const message of list(messages)) {
      if (!message?.id) { if (!unnamed.has(JSON.stringify(message))) upserts.push({ memberId, message }); continue; }
      here.add(message.id);
      const was = known.get(message.id);
      if (!was || !same(was, message)) upserts.push({ memberId, message, ...(was ? { was } : {}) });
    }
    for (const [id, was] of known) if (!here.has(id)) removed.push({ memberId, id, was });
  }
  return { upserts, removed };
}
export const noChanges = changes => !changes.upserts.length && !changes.removed.length;

function newer(mine, theirs, was) {
  if (same(mine, theirs)) return mine;
  if (was && same(mine, was)) return theirs; // unchanged here since they were in step
  if (TERMINAL.has(mine.status) && theirs.status === 'loading') return mine;
  if (TERMINAL.has(theirs.status) && mine.status === 'loading') return theirs;
  const a = time(mine.updatedAt), b = time(theirs.updatedAt);
  return Number.isFinite(b) && (!Number.isFinite(a) || b > a) ? theirs : mine;
}
function place(messages, message) {
  const at = time(message.startedAt);
  if (!Number.isFinite(at)) return [...messages, message];
  const index = messages.findIndex(item => time(item?.startedAt) > at);
  return index < 0 ? [...messages, message] : [...messages.slice(0, index), message, ...messages.slice(index)];
}
/** `current` with another window's changes; the same object when nothing differs. */
export function applyChanges(current = {}, changes, members = null) {
  let next = current;
  const write = (memberId, messages) => { if (next === current) next = { ...current, ...(current[SHARED_CONVERSATION_STATE] ? { [SHARED_CONVERSATION_STATE]: current[SHARED_CONVERSATION_STATE] } : {}) }; next[memberId] = messages; };
  const allowed = memberId => !members || members.has(memberId);
  for (const { memberId, message, was } of changes?.upserts || []) {
    if (!allowed(memberId)) continue;
    // A conversation put away here: its older messages don't come back.
    const cutoff = current[SHARED_CONVERSATION_STATE]?.cutoffs?.[memberId] || 0;
    if (cutoff && time(message.startedAt) <= cutoff) continue;
    const messages = list(next[memberId]), index = messages.findIndex(item => (message.id ? item?.id === message.id : same(item, message)));
    if (index < 0) { write(memberId, place(messages, message)); continue; }
    const chosen = newer(messages[index], message, was);
    if (chosen !== messages[index] && !same(chosen, messages[index])) write(memberId, messages.map((item, at) => (at === index ? chosen : item)));
  }
  for (const { memberId, id, was } of changes?.removed || []) {
    const messages = list(next[memberId]), found = messages.find(item => item?.id === id);
    if (!allowed(memberId) || !found || (was && !same(found, was))) continue; // changed here since: kept
    write(memberId, messages.filter(item => item?.id !== id));
  }
  return next;
}

// --- Which window saves ------------------------------------------------------------

/** Web Locks: the browser frees the lock when a window closes or crashes. */
function lockElection({ locks, name, hidden, changed }) {
  let leader = false, release = null, waiting = null, stopped = false, round = 0;
  const hold = mine => new Promise(resolve => {
    if (stopped || mine !== round) { resolve(); return; }
    leader = true; release = () => { leader = false; resolve(); changed(); };
    changed();
  });
  const queue = () => {
    if (stopped) return;
    const mine = round += 1, controller = new AbortController();
    waiting = controller;
    locks.request(name, { signal: controller.signal }, () => hold(mine)).then(() => {}, () => {}).finally(() => {
      if (mine !== round) return;
      leader = false; changed(); queue();
    });
  };
  return {
    start: queue,
    isLeader: () => leader,
    /** Take it from a window that doesn't answer; it learns that and waits its turn. */
    async takeOver() {
      if (leader || stopped) return leader;
      const mine = round += 1;
      waiting?.abort();
      const held = new Promise(resolve => {
        locks.request(name, { steal: true }, () => { resolve(); return hold(mine); }).then(() => {}, () => {}).finally(() => { resolve(); if (mine !== round) return; leader = false; changed(); queue(); });
      });
      await held;
      return leader;
    },
    stepAside() { if (leader && release) release(); },
    stop() { stopped = true; waiting?.abort(); release?.(); },
    hidden,
  };
}

/**
 * Without Web Locks (WKWebView before macOS 12.3): a lease on the shared disk,
 * renewed while held. Two windows can both think they hold it for a moment; the
 * bridge's revision check then turns one away, and it hands over instead.
 */
function leaseElection({ storage, id, name, changed, lease: { term, beat } }) {
  const key = `${name}.lease`;
  let timer = null, confirmed = false, suspended = false, stopped = false;
  const read = () => { try { const value = JSON.parse(storage.getItem(key) || 'null'); return value && typeof value.id === 'string' && Number.isFinite(value.until) ? value : null; } catch { return null; } };
  const write = () => { try { storage.setItem(key, JSON.stringify({ id, until: Date.now() + term })); return true; } catch { return false; } };
  const isLeader = () => { const held = read(); return confirmed && !stopped && held?.id === id && held.until > Date.now(); };
  const turn = () => {
    if (suspended || stopped) return;
    const held = read(), was = confirmed;
    if (!held || held.until <= Date.now()) { write(); confirmed = false; } // confirmed on the next turn, if nobody else took it
    else if (held.id === id) { write(); confirmed = true; }
    else confirmed = false;
    if (was !== confirmed) changed();
  };
  return {
    start() { turn(); timer = setInterval(turn, beat); timer.unref?.(); },
    isLeader,
    async takeOver() { write(); confirmed = false; await new Promise(done => { const wait = setTimeout(done, beat); wait.unref?.(); }); const mine = read()?.id === id; confirmed = mine; changed(); return isLeader(); },
    stepAside() { if (read()?.id === id) { confirmed = false; try { storage.removeItem(key); } catch { /* it expires */ } changed(); } },
    stop() { stopped = true; clearInterval(timer); if (read()?.id === id) { try { storage.removeItem(key); } catch { /* it expires */ } } },
    suspend(value) { suspended = value; },
  };
}

/** `lease` times are milliseconds; `hidden()` says whether this window can be seen. */
export function createElection({ id, locks, storage, name, hidden = () => false, lease = { term: 12_000, beat: 3_000 } }) {
  const listeners = new Set();
  const changed = () => { for (const listener of listeners) listener(); };
  const core = typeof locks?.request === 'function' ? lockElection({ locks, name, hidden, changed }) : leaseElection({ storage, id, name, changed, lease });
  return {
    start: () => core.start(), isLeader: () => core.isLeader(), takeOver: () => core.takeOver(), stop: () => core.stop(),
    onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    /** A hidden window's timers stop, so it lets a visible one save. Alone, it is elected again at once. */
    visibilityChanged() { if (hidden() && core.isLeader()) core.stepAside(); },
    suspend: value => core.suspend?.(value),
  };
}

// --- Saving ------------------------------------------------------------------------

/**
 * `state()` is this window's conversations now; `merge(update)` applies another
 * window's changes to them; `read()` and `save({ baseRevision, messagesByAgent })`
 * are the bridge. `flush()` resolves once the bridge has this window's words,
 * whoever saved them.
 */
export function createConversationSaver({ id, election, channel, read, save, state, merge, members = () => null, base, revision, onRevision = () => {}, onFailed = () => {}, ackMs = 4000 }) {
  let inStep = base, inStepRevision = revision, checked = false, pending = Promise.resolve(), closed = false, retired = false, sequence = 0;
  // Changes taken over from other windows and not yet visible in state().
  let inbox = [];
  const waiting = new Map(), received = new Map();
  const post = data => { try { channel?.postMessage(data); } catch { /* a closed channel answers nothing */ } };
  const combined = () => {
    let body = state();
    inbox = inbox.filter(changes => { const next = applyChanges(body, changes, members()); if (next === body) return false; body = next; return true; });
    return body;
  };
  const conflict = error => error?.status === 409;

  /** The newest state on the bridge with this window's own changes on top. */
  async function catchUp() {
    const saved = await read();
    if ((saved.revision || 0) !== inStepRevision) {
      const changes = diffConversations(inStep, combined());
      const onBridge = saved.messagesByAgent || {};
      // And what the bridge has that this window never saw comes into view.
      const theirs = diffConversations(inStep, onBridge);
      if (!noChanges(theirs)) { inbox.push(theirs); merge(current => applyChanges(current, theirs, members())); }
      inStep = onBridge; inStepRevision = saved.revision || 0;
      return applyChanges(onBridge, changes, members());
    }
    return null;
  }
  async function saveHere(tries = 0) {
    const starting = !checked;
    const merged = checked ? null : await catchUp();
    if (!election.isLeader()) return handOver();
    checked = true;
    const body = merged || combined();
    if (!merged) { const changes = diffConversations(inStep, body); if (noChanges(changes)) return undefined; }
    try {
      const saved = await save({ baseRevision: inStepRevision, messagesByAgent: body });
      inStep = body; inStepRevision = saved.revision; onRevision(saved.revision);
      return undefined;
    } catch (error) {
      // Another window was elected meanwhile (this one slept): it has the
      // newer revision, so these words go to it. Still elected: a real conflict.
      if (conflict(error) && !election.isLeader()) { checked = false; return handOver(); }
      // Taking over, a save the old window had under way can land in between.
      if (conflict(error) && starting && tries < 2) { checked = false; return saveHere(tries + 1); }
      throw error;
    }
  }
  async function handOver() {
    const body = combined(), changes = diffConversations(inStep, body);
    if (noChanges(changes)) return undefined;
    if (channel) {
      const seq = sequence += 1;
      const answer = await new Promise(resolve => {
        let timer = setTimeout(() => resolve(null), ackMs); timer.unref?.();
        // It answered, so it isn't asleep: a big save gets longer.
        received.set(seq, () => { clearTimeout(timer); timer = setTimeout(() => resolve(null), ackMs * 8); timer.unref?.(); });
        const stop = election.onChange(() => { if (election.isLeader()) resolve(null); });
        waiting.set(seq, resolve);
        post({ type: 'handover', from: id, seq, changes });
        void Promise.resolve().then(() => { if (election.isLeader()) resolve(null); });
        waiting.get(seq).done = () => { clearTimeout(timer); stop(); };
      }).finally(() => { waiting.get(seq)?.done?.(); waiting.delete(seq); received.delete(seq); });
      if (answer) { inStep = body; inStepRevision = answer.revision; onRevision(answer.revision); checked = false; return undefined; }
    }
    // Nobody answered (closed, asleep, no channel): this window saves.
    checked = false;
    if (!election.isLeader()) await election.takeOver();
    if (closed) return undefined;
    if (!election.isLeader()) throw Error('Another window is saving these conversations; your local draft is kept.');
    return saveHere();
  }
  // A window whose save the bridge refused won't save again before a reload, so
  // it must not stand in the way of one that can.
  function retire() {
    if (retired) return;
    retired = true; election.stop();
    try { channel?.close(); } catch { /* already closed */ }
  }
  async function taken(message) {
    if (closed || retired || !election.isLeader()) return; // the sender tries the next one
    const allowed = members();
    if (allowed && [...message.changes.upserts, ...message.changes.removed].some(change => !allowed.has(change.memberId))) return; // a member this window hasn't loaded
    post({ type: 'received', to: message.from, seq: message.seq });
    inbox.push(message.changes);
    merge(current => applyChanges(current, message.changes, members()));
    const result = pending.catch(() => {}).then(() => saveHere());
    pending = result.catch(() => {});
    try { await result; post({ type: 'saved', to: message.from, seq: message.seq, revision: inStepRevision }); }
    catch (error) {
      // Not an answer: the sender saves its own words, on top of what is there.
      post({ type: 'gone', to: message.from, seq: message.seq });
      retire(); onFailed(error);
    }
  }
  if (channel) channel.onmessage = ({ data }) => {
    if (data?.type === 'handover' && data.from !== id && Array.isArray(data.changes?.upserts) && Array.isArray(data.changes?.removed)) void taken(data);
    else if (data?.type === 'gone' && data.to === id) waiting.get(data.seq)?.(null);
    else if (data?.type === 'received' && data.to === id) received.get(data.seq)?.();
    else if (data?.type === 'saved' && data.to === id) waiting.get(data.seq)?.(data);
  };
  return {
    // Only needed if the window closes before the debounce expires.
    pendingMessages() {
      const draft = Object.create(null);
      for (const { memberId, message } of diffConversations(inStep, combined()).upserts) {
        (draft[memberId] ||= []).push(message);
      }
      return Object.keys(draft).length ? draft : null;
    },
    flush() {
      const result = pending.catch(() => {}).then(() => (closed || retired ? undefined : election.isLeader() ? saveHere() : handOver()));
      pending = result.catch(() => retire());
      return result;
    },
    close() { closed = true; election.stop(); for (const resolve of waiting.values()) resolve(null); try { channel?.close(); } catch { /* already closed */ } },
  };
}
