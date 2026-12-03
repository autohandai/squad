import { createHash } from 'node:crypto';

/**
 * Incremental refresh for the phone (contract 0.15, ADR-0320).
 *
 * A phone that saw `sync` in `snapshot.capabilities` adds `since` to a synced
 * command: "" when it holds nothing, otherwise the `etag` of the reply it
 * holds. The computer still builds the whole reply, then answers with one of
 *
 *   { ...reply, sync: { etag } }                         the whole reply
 *   { sync: { etag, unchanged: true } }                  nothing changed
 *   { sync: { etag, base, set, unset, collections } }    only what changed
 *
 * A delta names the top-level fields that changed (`set`), the ones that went
 * (`unset`), and for each keyed list the items that are new or changed
 * (`upsert`, matched by `key`) plus the full id order (`ids`) when the order or
 * membership changed. Without `ids` the list holds the same ids as before.
 *
 * The computer keeps only a fingerprint of the last two replies per phone,
 * command and parameters (field hashes and per-item hashes, never content),
 * so a restart or an evicted entry simply answers with the whole reply.
 * Requests without `since` (every phone before 0.15) get exactly the reply
 * they always had.
 */
export const SYNCED = Object.freeze({
  snapshot: { members: 'id', groups: 'id' },
  conversation: { turns: 'id' },
  'group.conversation': { messages: 'id' },
  inbox: { decisions: 'card.id' },
  tasks: { tasks: 'id' },
  announcements: { announcements: 'id' },
});
/** Fields that change on every call without meaning anything to the phone. */
const VOLATILE = Object.freeze({ snapshot: { computer: ['connectedAt'] } });
export const SINCE = /^[A-Za-z0-9_-]{0,64}$/;

const stable = value => Array.isArray(value) ? value.map(stable) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;
const hash = value => createHash('sha256').update(JSON.stringify(stable(value) ?? null)).digest('base64url').slice(0, 22);
const at = (item, path) => path.split('.').reduce((value, key) => value && typeof value === 'object' ? value[key] : undefined, item);
const sameList = (a, b) => a.length === b.length && a.every((value, index) => value === b[index]);

/** The fingerprint of one reply: a hash per field, and per item for keyed lists. */
export function fingerprint(command, data) {
  const lists = SYNCED[command] || {}, volatile = VOLATILE[command] || {}, fields = {}, collections = {};
  for (const [key, value] of Object.entries(data)) {
    const path = lists[key];
    if (path && Array.isArray(value)) {
      const ids = value.map(item => at(item, path));
      // A list the phone could not rebuild by id travels whole.
      if (ids.every(id => typeof id === 'string' && id) && new Set(ids).size === ids.length) {
        collections[key] = { key: path, ids, items: Object.fromEntries(value.map((item, index) => [ids[index], hash(item)])) };
        continue;
      }
    }
    const ignored = volatile[key];
    fields[key] = hash(ignored && value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter(([name]) => !ignored.includes(name))) : value);
  }
  return { etag: hash({ fields, collections: Object.fromEntries(Object.entries(collections).map(([key, list]) => [key, [list.key, list.ids, list.items]])) }), fields, collections };
}

/** What changed between two fingerprints, carrying the new values from `data`. */
export function delta(previous, next, data) {
  const set = {}, unset = [], collections = {};
  for (const [key, value] of Object.entries(next.fields)) if (previous.fields[key] !== value) set[key] = data[key];
  for (const [key, list] of Object.entries(next.collections)) {
    const before = previous.collections[key];
    // A field that became a list (or a list keyed differently) is sent whole.
    if (!before || before.key !== list.key) { set[key] = data[key]; continue; }
    const upsert = data[key].filter((item, index) => before.items[list.ids[index]] !== list.items[list.ids[index]]);
    const reordered = !sameList(before.ids, list.ids);
    if (upsert.length || reordered) collections[key] = { key: list.key, upsert, ...(reordered ? { ids: list.ids } : {}) };
  }
  for (const key of [...Object.keys(previous.fields), ...Object.keys(previous.collections)]) {
    if (!(key in next.fields) && !(key in next.collections)) unset.push(key);
  }
  return { set, unset, collections };
}

/** Per-device memory of what each phone was last sent; bounded and lossy by design. */
export function createSyncState({ maxKeys = 400, perKey = 2 } = {}) {
  const remembered = new Map();
  const keyOf = (deviceID, command, parameters) => `${deviceID}\n${command}\n${JSON.stringify(stable(parameters))}`;
  function remember(key, entry) {
    const list = (remembered.get(key) || []).filter(item => item.etag !== entry.etag);
    remembered.delete(key);
    remembered.set(key, [entry, ...list].slice(0, perKey));
    while (remembered.size > maxKeys) remembered.delete(remembered.keys().next().value);
  }
  return {
    /** The reply for a phone that sent `since`; `data` is the whole reply. */
    reply({ deviceID, command, parameters, since, data }) {
      if (!SYNCED[command] || !data || typeof data !== 'object' || Array.isArray(data)) return data;
      const key = keyOf(deviceID, command, parameters), next = fingerprint(command, data);
      const base = since ? (remembered.get(key) || []).find(item => item.etag === since) : null;
      remember(key, next);
      if (base && base.etag === next.etag) return { sync: { etag: next.etag, unchanged: true } };
      const whole = { ...data, sync: { etag: next.etag } };
      if (!base) return whole;
      const changed = { sync: { etag: next.etag, base: base.etag, ...delta(base, next, data) } };
      // A delta is only worth sending when it is smaller than the reply.
      return JSON.stringify(changed).length < JSON.stringify(whole).length ? changed : whole;
    },
    forget(deviceID) { for (const key of [...remembered.keys()]) if (key.startsWith(`${deviceID}\n`)) remembered.delete(key); },
    size: () => remembered.size,
  };
}
