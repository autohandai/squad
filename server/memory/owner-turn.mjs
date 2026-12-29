// Turns the owner started by typing in the app on this computer (ADR-0293).
// Shared dream lines are read only in these. The mark is a Symbol, so it
// follows a payload through the bridge but cannot arrive in a request body or
// come back out of a saved queue: a turn whose start is not known has none.
export const OWNER_TURN = Symbol('owner turn');
const CHANNEL_WORDS = Symbol('channel words');

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** The app's own pages send their origin; scripts, MCP clients and bridges do not. */
function fromTheApp(req) {
  const headers = req?.headers || {};
  if (headers.authorization) return false;
  try { return LOOPBACK.has(new URL(String(headers.origin || '')).hostname); } catch { return false; }
}

/** A copy of `payload`, marked only when the owner started this turn in the app. `person` is the bridge's own test. */
export function markOwnerTurn(payload, { req, remote = false, person = false }) {
  const copy = { ...payload };
  delete copy[OWNER_TURN]; delete copy[CHANNEL_WORDS];
  const elsewhere = copy.source || copy.teamMessage || copy._teamDepth || copy.channel || copy.channelId || copy.ephemeralSession || copy.collaboration;
  if (person === true && !remote && !elsewhere && fromTheApp(req)) copy[OWNER_TURN] = true;
  // A message the owner posted to a channel or group (ADR-0368): its words
  // count, but it is not the owner's one-to-one turn, so it opens nothing.
  const posted = (copy.channelId || copy.channel) && !(copy.source || copy.teamMessage || copy._teamDepth || copy.ephemeralSession) && (!copy.collaboration || copy.collaboration.role === 'member') && !/^(goal|routine|observer|agenda|draft|run)-/.test(String(copy.requestId || ''));
  if (posted && !remote && fromTheApp(req)) copy[CHANNEL_WORDS] = true;
  return copy;
}

/**
 * The words the owner typed in this turn, as the app's composer sent them:
 * kept only for a marked turn, so nothing a request, a queue, a teammate or
 * another app says about itself can become "the person said".
 */
export function typedByOwner(payload) {
  if (typeof payload?.[QUEUED_WORDS] === 'string') return payload[QUEUED_WORDS].slice(0, 20000);
  if (typeof payload?.[PHONE_WORDS] === 'string') return payload[PHONE_WORDS].slice(0, 20000);
  return (payload?.[OWNER_TURN] === true || payload?.[CHANNEL_WORDS] === true) && typeof payload.personTyped === 'string' ? payload.personTyped.slice(0, 20000) : '';
}

// A follow-up the owner typed while the member was busy waits in the queue.
// The store stamps its words from a marked payload only, and the dispatcher
// hands them to the turn under a mark of their own: enough for a dream to
// read, and not the owner's-turn mark, which shared dream lines need.
const QUEUED_WORDS = Symbol('queued words');

// The paired phone (contract 0.18). The phone host queues a message the
// phone typed itself with a direct call, after service.mjs has opened the
// packet with that device's key: no request carries it, so none can stand in
// for it, and nothing about it travels in a header, a body, a log or the
// item's launch. The store keeps the words only for a new item.
const PHONE_WORDS = Symbol('phone words');
/** A payload the phone host queues, with the phone's typed words and what it pasted. */
export function withPhoneWords(payload, text, pasted = []) {
  return { ...payload, [PHONE_WORDS]: String(text), personPasted: (Array.isArray(pasted) ? pasted : []).filter(item => typeof item === 'string').slice(0, 20).map(item => item.slice(0, 20000)) };
}

/** What the queue store keeps beside an item: {} unless the payload is the owner's own turn. */
export function stampWords(payload) {
  const typed = payload?.workTaskId || payload?.teamMessage ? '' : typedByOwner(payload);
  return typed ? { typed, pasted: (Array.isArray(payload.personPasted) ? payload.personPasted : []).filter(item => typeof item === 'string').slice(0, 20).map(item => item.slice(0, 20000)) } : {};
}

/** The words kept with an item, for the window that takes it back to send now. */
export const stampedWords = item => typeof item?.typed === 'string' && item.typed ? { typed: item.typed, pasted: Array.isArray(item.pasted) ? item.pasted : [] } : {};

/** What the dispatcher adds to a queued item's turn. */
export function queuedWords(item) {
  if (typeof item?.typed !== 'string' || !item.typed || item.workTaskId || item.launch?.teamMessage) return {};
  return { [QUEUED_WORDS]: item.typed, personPasted: Array.isArray(item.pasted) ? item.pasted : [] };
}

/** What a dream may read of a run: the owner's typed words, or ''. A run saved without them has none. */
export function typedInRun(run) {
  if (!run || run.rewound === true || run.teamMessage || typeof run.typed !== 'string') return '';
  // In a channel or group `typed` is kept only for what the owner posted there.
  return run.channel ? (run.channel.channelId ? run.typed : '') : run.person === true ? run.typed : '';
}
