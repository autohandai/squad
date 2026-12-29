import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { readPersistentJson, writePersistentJson } from '../persistent-json.mjs';
import { TEAM_MEMORY_LIMIT, cleanMemoryText, looksSecret, memoryKey } from '../team/store.mjs';
import { collectMemories, digest, isSeededMemory, teamMemoryRecord } from './collect.mjs';
import { createMemoryVectorClient } from './vector-client.mjs';
import { normalizeDreamSettings } from '../../src/lib/dreaming.js';

export const MEMORY_KINDS = Object.freeze(['memory', 'lesson', 'decision', 'preference', 'discovery', 'artifact']);
export const MEMORY_RELATIONS = Object.freeze(['references', 'supports', 'contradicts']);
export const DEFAULT_COLLECTION = Object.freeze({ team: true, members: true, profiles: true, cli: true, artifacts: true, folders: [], colors: {} });
const empty = () => ({ version: 1, settings: { ...DEFAULT_COLLECTION }, groups: [], metadata: {}, links: [] });
const error = (message, status = 400) => Object.assign(new Error(message), { status });
const label = value => String(value || '').replace(/\s+/g, ' ').trim().slice(0, 80);
const folderName = path => path.split(/[\\/]/).filter(Boolean).at(-1) || 'Shared Markdown';

/** A shared dream line: another local member, and only in a turn the owner started (owner-turn.mjs). */
const readsDream = (record, actor) => actor?.ownerTurn === true && (record.dreamReaders || []).includes(actor.memberId);
/**
 * A line learnt in, or shared with, a channel or group (ADR-0368): its other
 * members now, in any turn, as the channel's own messages already are.
 */
const readsWork = (record, actor) => Boolean(actor?.memberId) && (record.workReaders || []).includes(actor.memberId);
export function canReadMemory(record, actor) {
  // What others may read of a note is a record of its own, for them only.
  if (record.sharedCopy) return readsDream(record, actor) || readsWork(record, actor);
  if (!actor) return true; // The local person's library, never agent arguments.
  return readsWork(record, actor) || record.scope === 'team' || (record.scope === 'member' && record.ownerId === actor.memberId) || (record.sharedWith || []).includes(actor.memberId) || readsDream(record, actor) || (record.scope === 'project' && actor.workspace && record.workspace === resolve(actor.workspace));
}
function canChange(record, actor) {
  return !actor || (record.authorId && record.authorId === actor.memberId) || (record.scope === 'member' && record.ownerId === actor.memberId);
}

/**
 * A dream line as another member reads it (ADR-0293): the line and who
 * dreamt it, without the titles, tags and groups its owner may have added.
 */
function sharedView(record, actor) {
  const { dreamReaders = [], dreamerName = '', sharedCopy, workReaders = [], workChannel = null, ownerName = '', ...own } = record;
  if (!actor) return { ...own, workReaders, dreamReaders, workChannel };
  if (actor.memberId === record.ownerId || (record.sharedWith || []).includes(actor.memberId)) return own;
  if (workReaders.includes(actor.memberId)) return { id: record.id, kind: 'memory', scope: record.scope, text: record.text, title: record.sourceTitle, sourceTitle: record.sourceTitle, tags: [], sharedWith: [], ownerId: record.ownerId, authorId: record.authorId, authorName: ownerName || record.authorName || '', workspace: '', sourceType: record.sourceType, sourceKey: '', sourceRef: '', sourceLabel: `From ${ownerName || 'another member'}${workChannel ? `, ${workChannel.kind === 'group' ? 'in the group ' : 'in #'}${workChannel.name}` : ''}`, learntIn: workChannel ? { channelId: workChannel.id, name: workChannel.name, kind: workChannel.kind } : null, createdAt: record.createdAt, updatedAt: record.updatedAt };
  if (!dreamReaders.includes(actor.memberId)) return own;
  return { id: record.id, kind: 'memory', scope: record.scope, text: record.text, title: record.sourceTitle, sourceTitle: record.sourceTitle, tags: [], sharedWith: [], ownerId: record.ownerId, authorId: record.ownerId, authorName: dreamerName, workspace: '', sourceType: record.sourceType, sourceKey: record.sourceKey, sourceRef: '', sourceLabel: `Shared from ${dreamerName || 'another member'}’s dreams`, createdAt: record.createdAt, updatedAt: record.updatedAt };
}

const at = record => String(record.updatedAt || record.createdAt || '');
const SORTS = {
  recent: (a, b) => at(b).localeCompare(at(a)),
  oldest: (a, b) => Number(!at(a)) - Number(!at(b)) || at(a).localeCompare(at(b)),
  title: (a, b) => a.title.localeCompare(b.title),
};
const channelsOf = record => [...new Set([record.origin?.channelId, ...(record.channels || [])].filter(Boolean))];
/** Who a memory reaches, in one word: everyone, some other members, or its owner alone. */
export const sharingOf = record => record.scope === 'team' ? 'team' : record.scope === 'project' ? 'project'
  : (record.sharedWith || []).length || (record.workReaders || []).length || (record.dreamReaders || []).length ? 'shared' : 'private';
function countsOf(records) {
  const counts = { team: 0, project: 0, shared: 0, private: 0, sources: {}, channels: {} };
  for (const record of records) {
    counts[sharingOf(record)]++;
    counts.sources[record.sourceType] = (counts.sources[record.sourceType] || 0) + 1;
    for (const id of channelsOf(record)) counts.channels[id] = (counts.channels[id] || 0) + 1;
  }
  return counts;
}

/**
 * Private memories that read like one channel's work but were saved before
 * Squad recorded where (ADR-0368). Only a suggestion for the person: the
 * same line is kept by two of its members, or it names two others in it or
 * the channel itself. Nothing is shared until they say so.
 */
export function suggestChannels(records, rooms, members) {
  const names = new Map(members.map(member => [member.id, String(member.name || '').trim().toLowerCase()]));
  const has = (text, name) => name.length > 2 && new RegExp(`(^|[^\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'u').test(text);
  const own = records.filter(record => record.scope === 'member' && !record.origin && !record.keepPrivate && sharingOf(record) === 'private');
  const holders = new Map();
  for (const record of own) { const key = memoryKey(record.text); holders.set(key, (holders.get(key) || new Set()).add(record.ownerId)); }
  const taken = new Set(), suggestions = [];
  // The smallest room first: a line about five people belongs to their channel, not the squad's.
  for (const room of rooms.filter(item => item.memberIds.length > 1).sort((a, b) => a.memberIds.length - b.memberIds.length)) {
    const ids = own.filter(record => {
      if (taken.has(record.id) || !room.memberIds.includes(record.ownerId)) return false;
      const text = record.text.toLowerCase();
      return [...holders.get(memoryKey(record.text))].filter(id => room.memberIds.includes(id)).length > 1
        || room.memberIds.filter(id => id !== record.ownerId && has(text, names.get(id) || '')).length > 1
        || has(text, room.name.toLowerCase());
    }).map(record => record.id);
    for (const id of ids) taken.add(id);
    if (ids.length) suggestions.push({ channelId: room.id, ids });
  }
  return suggestions;
}

/** One collection, one authorization boundary for the app and managed MCP. */
export function createMemoryService({ stateDir, rootDir, agentsDir, members, teamStore, emit = () => {}, vectorClient, artifacts = async () => [], notes = async () => [], sharesDreams = async () => false, localMember = async () => true, channels = async () => [] } = {}) {
  const file = join(stateDir, 'memory', 'library.json');
  const vectors = vectorClient || createMemoryVectorClient({ rootDir, stateDir });
  let mutation = Promise.resolve(), collection;

  async function state() {
    const saved = await readPersistentJson(file, empty());
    if (!saved || saved.version !== 1 || !Array.isArray(saved.groups) || typeof saved.metadata !== 'object' || !Array.isArray(saved.links)) throw error('The memory library settings could not be read. Your source memories are unchanged; restore the saved library file before editing.', 503);
    return { ...empty(), ...saved, settings: { ...DEFAULT_COLLECTION, ...saved.settings } };
  }
  /** Channels and groups as they are now; unreadable ones share nothing. */
  async function rooms() {
    let list = [];
    try { list = await channels(); } catch { list = []; }
    return new Map((Array.isArray(list) ? list : []).filter(item => item?.id).map(item => [item.id, { id: item.id, name: String(item.name || 'channel'), kind: item.kind === 'group' ? 'group' : 'channel', memberIds: Array.isArray(item.memberIds) ? item.memberIds : [] }]));
  }
  /**
   * Which channels a private line is open to (ADR-0368): the one it was learnt
   * in, while the squad shares its work and the line was not kept private, and
   * any the person or its owner shared it with.
   */
  function openTo(record, settings, meta, room) {
    if (record.scope === 'team') return [];
    const ids = new Set((meta?.channels || []).filter(id => room.has(id)));
    const learnt = record.origin?.channelId;
    if (record.scope === 'member' && learnt && room.has(learnt) && settings.shareWork !== false && meta?.keepPrivate !== true) ids.add(learnt);
    return [...ids];
  }
  function mutate(operation) {
    const pending = mutation.then(async () => {
      const value = await state();
      const result = await operation(value);
      await writePersistentJson(file, value);
      collection = undefined;
      emit('memory.changed', { reason: 'library' });
      return result;
    });
    mutation = pending.catch(() => {});
    return pending;
  }
  async function collect() {
    // Requests in the same frame share disk I/O, but a later refresh always
    // reconciles source deletion and edits. No stale source content is retained.
    if (!collection) {
      const pending = (async () => {
      await mutation;
      const saved = await state();
      const collected = await collectMemories({ members, teamStore, settings: saved.settings, agentsDir });
      if (saved.settings.artifacts) {
        collected.records.push(...await artifacts());
        collected.sources.push({ id: 'artifacts', label: 'Member artifacts', enabled: true });
      }
      // Notes a member keeps when it dreams (ADR-0293), private to that member.
      if (saved.settings.members) collected.records.push(...await notes());
      const collectedRecords = collected.records.filter(item => !isSeededMemory(item));
      const records = collectedRecords.map(item => ({ ...item, ...(saved.metadata[item.id] || {}), sourceTitle: item.title, title: saved.metadata[item.id]?.title || item.title, sharedWith: saved.metadata[item.id]?.sharedWith || [], tags: [...new Set([...(item.tags || []), ...(saved.metadata[item.id]?.tags || [])])] }));
      // Who may read dream lines is worked out on every read, so a switch
      // turned off withdraws them at once. Anything unreadable shares nothing.
      const yes = async check => { try { return (await check()) === true; } catch { return false; } };
      const names = new Map(collected.members.map(person => [person.id, person.name || '']));
      const readers = [];
      const room = await rooms();
      const open = new Map(records.map(item => [item, openTo(item, saved.settings, saved.metadata[item.noteId || item.id], room)]));
      if (records.some(item => ((item.dream || item.sharedCopy) && item.scope === 'member') || open.get(item).length)) {
        for (const id of names.keys()) if (await yes(() => localMember(id))) readers.push(id);
      }
      const sharing = new Map();
      for (const item of records) {
        delete item.dreamReaders; delete item.workReaders; delete item.workChannel;
        const ids = open.get(item);
        if (ids.length) {
          item.workReaders = readers.filter(id => id !== item.ownerId && ids.some(channelId => room.get(channelId).memberIds.includes(id)));
          item.workChannel = room.get(ids.includes(item.origin?.channelId) ? item.origin.channelId : ids[0]);
          item.ownerName = names.get(item.ownerId) || '';
        }
        // A note's copy for a channel is for that channel only.
        if ((item.origin && item.sharedCopy) || saved.metadata[item.noteId || item.id]?.keepPrivate === true) continue;
        if (!(item.dream || item.sharedCopy) || item.scope !== 'member' || !names.has(item.ownerId)) continue;
        if (!sharing.has(item.ownerId)) sharing.set(item.ownerId, await yes(() => sharesDreams(item.ownerId)));
        if (sharing.get(item.ownerId)) { item.dreamReaders = readers.filter(id => id !== item.ownerId); item.dreamerName = names.get(item.ownerId); }
      }
      // Source fields and visibility cannot be replaced by curation metadata.
      return { ...collected, records, rooms: [...room.values()], groups: saved.groups, settings: saved.settings, links: saved.links };
      })();
      collection = pending;
      pending.finally(() => { if (collection === pending) collection = undefined; }).catch(() => {});
    }
    return collection;
  }
  async function index(records) {
    // Retain complete source text in the library. The compact search features
    // have an explicit per-document budget so every collected ID is indexed.
    const budget = Math.min(32000, Math.floor((15 * 1024 * 1024) / Math.max(1, records.length)));
    let truncatedDocuments = 0;
    const documents = records.map(item => { const text = Buffer.from(`${item.dreamReaders || item.workReaders ? item.sourceTitle : item.title}\n${item.text}`, 'utf8'); if (text.length > budget) truncatedDocuments++; return { id: item.id, text: text.subarray(0, budget).toString('utf8') }; });
    try { return { available: true, ...await vectors.request({ op: 'sync', documents }), truncatedDocuments }; }
    catch (failure) { return { available: false, engine: 'turbovec', error: failure.message }; }
  }
  async function list({ actor, query = '', owner = '', scope = '', kind = '', group = '', tag = '', channel = '', source = '', sharing = '', sort = '', limit = 500, offset = 0, similarity = false } = {}) {
    const data = await collect();
    const allVisible = data.records.filter(record => canReadMemory(record, actor)).map(record => sharedView(record, actor));
    let records = allVisible.filter(record => (!owner || record.ownerId === owner) && (!scope || record.scope === scope) && (!kind || record.kind === kind) && (!group || (group === '__ungrouped' ? !record.groupId : record.groupId === group)) && (!tag || record.tags.includes(tag))
      && (!channel || channelsOf(record).includes(channel)) && (!source || record.sourceType === source) && (!sharing || sharingOf(record) === sharing));
    const engine = await index(data.records);
    const needle = String(query).trim().slice(0, 2000);
    if (needle) {
      const words = needle.toLowerCase().split(/\s+/).filter(Boolean);
      const exact = new Set(records.filter(item => words.every(word => `${item.title} ${item.text} ${item.tags.join(' ')}`.toLowerCase().includes(word))).map(item => item.id));
      let hits = [];
      if (engine.available && records.length) {
        try { hits = (await vectors.request({ op: 'search', query: needle, allowedIds: records.map(item => item.id), limit: 100 })).hits || []; }
        catch (failure) { engine.available = false; engine.error = failure.message; }
      }
      const scores = new Map(hits.filter(hit => Number(hit.score) >= 0.12).map(hit => [hit.id, Number(hit.score)]));
      records = records.filter(item => exact.has(item.id) || scores.has(item.id)).map(item => ({ ...item, score: (exact.has(item.id) ? 1 : 0) + (scores.get(item.id) || 0) })).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    } else if (SORTS[sort]) records.sort((a, b) => SORTS[sort](a, b) || a.id.localeCompare(b.id));
    else records.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)) || a.id.localeCompare(b.id));
    const total = records.length;
    const count = Math.min(5000, Math.max(1, Number(limit) || 500));
    const start = Math.max(0, Number(offset) || 0);
    records = records.slice(start, start + count);
    const ids = new Set(records.map(item => item.id));
    const links = data.links.filter(link => ids.has(link.from) && ids.has(link.to));
    if (similarity && engine.available && records.length) {
      const candidates = records.slice(0, 160);
      const pairs = new Set(links.map(link => [link.from, link.to].sort().join('\0')));
      for (let i = 0; i < candidates.length; i += 12) {
        await Promise.all(candidates.slice(i, i + 12).map(async record => {
          try {
            const query = Buffer.from(record.text, 'utf8').subarray(0, 16000).toString('utf8');
            const hits = (await vectors.request({ op: 'search', query, allowedIds: records.map(item => item.id), limit: 4 })).hits || [];
            for (const hit of hits) {
              if (hit.id === record.id || hit.score < 0.24 || !ids.has(hit.id)) continue;
              const key = [record.id, hit.id].sort().join('\0');
              if (pairs.has(key)) continue;
              pairs.add(key); links.push({ id: `similar:${digest(key)}`, from: record.id, to: hit.id, relation: 'similar', derived: true, score: hit.score });
            }
          } catch (failure) { engine.available = false; engine.error = failure.message; }
        }));
      }
    }
    const visibleIds = new Set(allVisible.map(item => item.id));
    return { records: records.map(record => ({ ...record, editable: record.sourceType === 'team' && canChange(record, actor) })), total, offset: start, hasMore: start + count < total, collected: allVisible.length,
      ...(actor ? {} : { channels: data.rooms, counts: countsOf(allVisible), suggestions: suggestChannels(allVisible, data.rooms, data.members), capacity: { used: (await teamStore.read()).memory.length, limit: TEAM_MEMORY_LIMIT } }),
      members: actor ? data.members.map(({ id, name, role, color }) => ({ id, name, role, color })) : data.members,
      groups: data.groups.filter(item => !actor || allVisible.some(record => record.groupId === item.id)),
      links, settings: actor ? undefined : data.settings, sources: actor ? undefined : data.sources,
      warnings: data.warnings.filter(item => !actor || !item.ownerId || item.ownerId === actor.memberId).map(item => actor ? { message: item.message.replace(/\/[^ ]+/g, '[local source]') } : item),
      index: { ...engine, encoderLabel: 'Local text similarity', note: 'Offline token and phrase features; no external embedding model or API.' },
      totalLinks: data.links.filter(link => visibleIds.has(link.from) && visibleIds.has(link.to)).length };
  }
  async function get(id, actor) {
    const data = await collect();
    let record = data.records.find(item => item.id === id && canReadMemory(item, actor));
    if (!record) {
      // Source inclusion is not deletion or revocation of canonical team
      // memory. Existing update/forget calls by exact ID keep working even
      // when that source is excluded from the searchable library.
      const entry = (await teamStore.read()).memory.find(item => item.id === id);
      const source = entry && teamMemoryRecord(entry);
      const metadata = (await state()).metadata[id] || {};
      const candidate = source && { ...source, ...metadata, tags: [...new Set([...(source.tags || []), ...(metadata.tags || [])])], sharedWith: metadata.sharedWith || [] };
      if (candidate && canReadMemory(candidate, actor)) record = candidate;
    }
    if (!record) throw error('That memory is not available to you.', 404);
    return sharedView(record, actor);
  }
  async function updateSettings(input) {
    return mutate(saved => {
      const next = { ...saved.settings };
      for (const key of ['team', 'members', 'profiles', 'cli', 'artifacts']) if (key in input) next[key] = input[key] === true;
      if ('colors' in input) {
        if (!input.colors || typeof input.colors !== 'object' || Array.isArray(input.colors) || Object.keys(input.colors).length > 1000) throw error('Choose valid member colors.');
        next.colors = Object.fromEntries(Object.entries(input.colors).filter(([id, color]) => /^[A-Za-z0-9_.:-]{1,200}$/.test(id) && /^#[0-9a-f]{6}$/i.test(color)));
      }
      if ('folders' in input) {
        if (!Array.isArray(input.folders) || input.folders.length > 8) throw error('Choose up to eight Markdown folders.');
        next.folders = input.folders.map(folder => {
          const path = String(folder.path || '').trim();
          if (!path || !/^(\/|[A-Za-z]:[\\/])/.test(path) || path.includes('\0')) throw error('Use the full path to a Markdown memory folder.');
          return { id: `folder:${digest(resolve(path))}`, label: label(folder.label) || folderName(path), path: resolve(path) };
        });
      }
      // Dreaming's squad-wide default (ADR-0293); a member may keep its own.
      if ('dreaming' in input) next.dreaming = normalizeDreamSettings(input.dreaming);
      if ('shareDreams' in input) next.shareDreams = input.shareDreams === true;
      // What members learn together, on by default (ADR-0368).
      if ('shareWork' in input) next.shareWork = input.shareWork === true;
      saved.settings = next;
      return next;
    });
  }
  async function group(input) {
    return mutate(saved => {
      const name = label(input.name);
      if (!name) throw error('Give the group a name.');
      if (looksSecret(name)) throw error('That looks like a password or key. Secrets belong in the vault, never in memory groups.');
      const existing = input.id && saved.groups.find(item => item.id === input.id);
      if (input.id && !existing) throw error('That group no longer exists.', 404);
      if (saved.groups.some(item => item.id !== input.id && item.name.toLowerCase() === name.toLowerCase())) throw error('A group already has that name.');
      const item = { id: existing?.id || `mg_${randomUUID()}`, name, color: /^#[0-9a-f]{6}$/i.test(input.color) ? input.color : existing?.color || '#6c9fe8' };
      if (existing) Object.assign(existing, item); else { if (saved.groups.length >= 100) throw error('The library has reached 100 groups.'); saved.groups.push(item); }
      return item;
    });
  }
  async function removeGroup(id) {
    return mutate(saved => { saved.groups = saved.groups.filter(item => item.id !== id); for (const meta of Object.values(saved.metadata)) if (meta.groupId === id) delete meta.groupId; return { id }; });
  }
  async function curate(id, input, actor) {
    const record = await get(id, actor);
    if (!canChange(record, actor)) throw error('Only the owner or the person can organize this memory.', 403);
    return mutate(saved => {
      const meta = { ...(saved.metadata[id] || {}) };
      if ('groupId' in input) { if (input.groupId && !saved.groups.some(item => item.id === input.groupId)) throw error('Choose an existing memory group.'); meta.groupId = String(input.groupId || ''); }
      if ('tags' in input) { if (!Array.isArray(input.tags) || input.tags.length > 20) throw error('Use up to 20 tags.'); meta.tags = [...new Set(input.tags.map(label).filter(Boolean))]; }
      if ('kind' in input) { if (!MEMORY_KINDS.includes(input.kind)) throw error('Choose a memory kind.'); meta.kind = input.kind; }
      if ('title' in input) { const title = label(input.title); if (!title) throw error('Give the memory a title.'); meta.title = title; }
      if ('pinned' in input) meta.pinned = input.pinned === true;
      // Kept to its owner: this also takes back every share it had.
      if (input.keepPrivate === true && record.scope !== 'member') throw error('Only one member’s memory can be kept private.');
      if ('keepPrivate' in input) { meta.keepPrivate = input.keepPrivate === true; if (meta.keepPrivate) { delete meta.channels; delete meta.sharedWith; } }
      if (looksSecret([meta.title || '', ...(meta.tags || [])].join('\n'))) throw error('That looks like a password or key. Secrets belong in the vault, never in memory labels.');
      saved.metadata[id] = meta;
      return { ...record, ...meta };
    });
  }
  async function remember(input, actor, { dream = false } = {}) {
    const alone = input.scope === 'private';
    const scope = input.scope === 'me' || alone ? 'member' : input.scope || 'team';
    const people = await members();
    const memberId = actor?.memberId || String(input.memberId || '');
    if (scope === 'member' && !people.some(item => item.id === memberId && !item.removed)) throw error('Choose a current member for a private memory.');
    const workspace = actor ? actor.workspace : String(input.workspace || '');
    if (scope === 'project' && !workspace) throw error('A project memory needs the current project folder.');
    const owner = people.find(item => item.id === actor?.memberId);
    // Only a channel this member is in now can be where it learnt something.
    const learnt = actor?.channel?.channelId ? (await rooms()).get(actor.channel.channelId) : null;
    const origin = learnt?.memberIds.includes(memberId) ? { channelId: learnt.id, channelName: learnt.name, threadId: actor.channel.threadId } : null;
    const entry = await teamStore.remember({ origin, text: cleanMemoryText(input.text), scope, memberId, workspace, authorId: actor?.memberId || '', authorName: owner?.name || (input.from === 'app' ? 'A connected app' : 'You'), source: actor ? 'member' : input.from === 'app' ? 'app' : 'person', dream });
    collection = undefined;
    if (alone && !entry.duplicate) await curate(entry.id, { keepPrivate: true }, actor);
    if (input.channelId && scope === 'member') await shareWithChannel(entry.id, String(input.channelId), actor);
    if (input.kind || input.groupId || input.tags) await curate(entry.id, { ...(input.kind ? { kind: input.kind } : {}), ...(input.groupId ? { groupId: input.groupId } : {}), ...(input.tags ? { tags: input.tags } : {}) }, actor);
    emit('team.memory.changed', { id: entry.id });
    return entry;
  }
  async function update(id, text, actor, { expectedText, editedBy } = {}) {
    const record = await get(id, actor);
    if (record.sourceType !== 'team') throw error('This memory is collected from a source. Edit its original file or member profile, then refresh.');
    const entry = await teamStore.updateMemory(id, text, { ...(actor ? { actorId: actor.memberId } : { person: true }), ...(expectedText !== undefined ? { expectedText } : {}), ...(editedBy ? { editedBy } : {}) });
    collection = undefined;
    emit('team.memory.changed', { id }); return entry;
  }
  async function forget(id, actor) {
    const record = await get(id, actor);
    if (record.sourceType !== 'team') throw error('This memory is collected from a source. Remove it from its original file or member profile, then refresh.');
    const entry = await teamStore.forget(id, actor ? { actorId: actor.memberId } : { person: true });
    const kept = await mutate(saved => {
      const links = saved.links.filter(link => link.from === id || link.to === id), metadata = saved.metadata[id];
      delete saved.metadata[id]; saved.links = saved.links.filter(link => !links.includes(link));
      return { entry, metadata, links };
    });
    forgotten.set(id, kept);
    if (forgotten.size > 200) forgotten.delete(forgotten.keys().next().value);
    emit('team.memory.changed', { id }); return entry;
  }
  // What was forgotten since Squad started, so Undo can put it back with its
  // labels, sharing and links. Never written down: forgotten means forgotten.
  const forgotten = new Map();
  async function unforget(id) {
    const kept = forgotten.get(id);
    if (!kept) throw error('This can no longer be undone. Add the memory again.', 410);
    const entry = await putBack(kept);
    forgotten.delete(id);
    return entry;
  }
  async function putBack({ entry: before, metadata, links = [] }) {
    const entry = await teamStore.restore(before);
    if (!entry.duplicate) await mutate(saved => {
      if (metadata) saved.metadata[entry.id] = metadata;
      const own = value => value === before.id ? entry.id : value;
      saved.links.push(...links.map(link => ({ ...link, from: own(link.from), to: own(link.to) })));
    });
    collection = undefined;
    emit('team.memory.changed', { id: entry.id });
    return entry;
  }
  /** Opens a memory to a channel or group, or takes it back: whoever is in it now. */
  async function shareWithChannel(id, channelId, actor, revoke = false) {
    const record = await get(id, actor);
    if (!canChange(record, actor)) throw error('Only the owner or the person can share this memory.', 403);
    if (record.scope === 'team') throw error('The whole team already reads this memory.');
    const room = (await rooms()).get(channelId);
    if (!revoke && (!room || (actor && !room.memberIds.includes(actor.memberId)))) throw error('Choose a current channel or group.');
    return mutate(saved => {
      const meta = saved.metadata[id] ||= {};
      const rest = (meta.channels || []).filter(item => item !== channelId);
      meta.channels = revoke ? rest : [...rest, channelId].slice(-20);
      // Taking back the channel it was learnt in is keeping it private.
      if (record.origin?.channelId === channelId) meta.keepPrivate = revoke; else if (!revoke) delete meta.keepPrivate;
      return { id, channels: meta.channels, keepPrivate: meta.keepPrivate === true };
    });
  }
  /** One action on several memories, the person's only. Each one stands alone, and what was refused is said. */
  async function bulk({ ids, action, ...input } = {}) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 500) throw error('Choose between 1 and 500 memories.');
    const work = { forget: id => forget(id), group: id => curate(id, { groupId: input.groupId || '' }), private: id => curate(id, { keepPrivate: true }),
      channel: id => shareWithChannel(id, String(input.channelId || '')), unchannel: id => shareWithChannel(id, String(input.channelId || ''), undefined, true),
      tag: async id => { const { tags } = await get(id); return curate(id, { tags: [...tags, label(input.tag)] }); } }[action];
    if (!work || (action === 'tag' && !label(input.tag))) throw error('Choose what to do with these memories.');
    const done = [], refused = [];
    for (const id of [...new Set(ids.map(String))]) { try { await work(id); done.push(id); } catch (failure) { refused.push({ id, reason: failure.message }); } }
    return { done, refused };
  }
  /**
   * Several copies of one fact become one: the oldest stays, and everyone who
   * could read a copy can still read it. Only for lines saved in Squad.
   */
  async function combine(ids) {
    const all = (await collect()).records.filter(item => (ids || []).includes(item.id));
    if (all.length < 2 || new Set(all.map(item => memoryKey(item.text))).size !== 1) throw error('Choose two or more copies of the same memory.');
    if (all.some(item => item.sourceType !== 'team')) throw error('Copies in a member’s profile are changed there, not here.');
    if (all.some(item => item.scope === 'project')) throw error('A project memory stays with its folder.');
    const [first, ...copies] = [...all].sort((a, b) => Number(a.scope !== 'team') - Number(b.scope !== 'team') || String(a.createdAt).localeCompare(String(b.createdAt)));
    // Shared first, removed after: a stop halfway leaves an extra copy, never a member without the fact.
    if (first.scope !== 'team') await mutate(saved => {
      const meta = saved.metadata[first.id] ||= {};
      const readers = all.flatMap(item => [item.ownerId, ...(item.sharedWith || [])]).filter(id => id && id !== first.ownerId);
      meta.sharedWith = [...new Set([...(meta.sharedWith || []), ...readers])];
      meta.channels = [...new Set(all.flatMap(item => [...(item.channels || []), ...(item.workReaders?.length && item.origin ? [item.origin.channelId] : [])]))];
      delete meta.keepPrivate;
    });
    for (const copy of copies) await forget(copy.id);
    return { id: first.id, removed: copies.map(item => item.id) };
  }
  /**
   * What goes into a member's prompt besides its own (ADR-0368): in a channel
   * or group, what the others there learnt in it; anywhere, lines someone
   * shared with this member by name. Reads the saved lines only, not every
   * profile and folder, because it runs before each turn.
   */
  async function workLines({ memberId, channelId = '' }) {
    const [team, saved, room, people] = await Promise.all([teamStore.read(), state(), rooms(), members()]);
    const names = new Map(people.filter(item => !item.removed).map(item => [item.id, item.name || '']));
    const here = channelId && room.get(channelId)?.memberIds.includes(memberId) ? channelId : '';
    const local = here && await Promise.resolve(localMember(memberId)).then(value => value === true, () => false);
    const lines = { channel: [], shared: [], channelName: here ? room.get(here).name : '' };
    // Profile lines count only when someone shared one; most squads never need them.
    const profileShares = Object.entries(saved.metadata).some(([id, meta]) => !id.startsWith('tm_') && ((meta.sharedWith || []).length || (meta.channels || []).length));
    const profiles = profileShares ? (await collectMemories({ members: async () => people, teamStore: { read: async () => ({ memory: [] }) }, settings: { members: true, profiles: true, folders: [] }, agentsDir })).records : [];
    for (const entry of [...team.memory.map(teamMemoryRecord).filter(Boolean), ...profiles]) {
      if (entry.scope !== 'member' || entry.ownerId === memberId || !names.has(entry.ownerId)) continue;
      const meta = saved.metadata[entry.id], line = { text: entry.text, from: names.get(entry.ownerId) };
      if (local && openTo(entry, saved.settings, meta, room).includes(here)) lines.channel.push(line);
      else if ((meta?.sharedWith || []).includes(memberId)) lines.shared.push(line);
    }
    return lines;
  }
  async function share(id, memberId, actor, revoke = false) {
    const record = await get(id, actor);
    if (!canChange(record, actor)) throw error('Only the owner or the person can share this memory.', 403);
    if (!(await members()).some(item => item.id === memberId && !item.removed)) throw error('Choose a current teammate.');
    return mutate(saved => {
      const meta = saved.metadata[id] ||= {};
      meta.sharedWith = revoke ? (meta.sharedWith || []).filter(item => item !== memberId) : [...new Set([...(meta.sharedWith || []), memberId])];
      return { id, sharedWith: meta.sharedWith };
    });
  }
  async function relate(input, actor) {
    const [from, to] = await Promise.all([get(input.from, actor), get(input.to, actor)]);
    if (!canChange(from, actor)) throw error('Only the source memory owner or the person can add a relationship.', 403);
    if (from.id === to.id || !MEMORY_RELATIONS.includes(input.relation)) throw error('Choose two different memories and a saved relationship.');
    const evidence = String(input.evidence || '').trim().slice(0, 500);
    if (!evidence) throw error('Say why these memories are related. Text similarity alone is not evidence.');
    if (looksSecret(evidence)) throw error('That looks like a password or key. Secrets belong in the vault, never in memory evidence.');
    return mutate(saved => {
      const existing = saved.links.find(item => item.from === from.id && item.to === to.id && item.relation === input.relation);
      const link = { id: existing?.id || `ml_${randomUUID()}`, from: from.id, to: to.id, relation: input.relation, evidence, derived: false, authorId: actor?.memberId || '', createdAt: new Date().toISOString() };
      if (existing) Object.assign(existing, link); else { if (saved.links.length >= 10_000) throw error('The saved relationship limit has been reached.'); saved.links.push(link); }
      return link;
    });
  }
  // ── Dream dialogs (ADR-0304) ──────────────────────────────────────────
  // What a member may bring: its dream lines others may read now, and the
  // links between two of them (relation only; evidence is free text).
  async function shareableParts(memberId, readerId = '') {
    const data = await collect();
    const lines = data.records.filter(record => record.ownerId === memberId && record.sourceType === 'team' && record.scope === 'member' && !record.sharedCopy
      && (record.dreamReaders || []).length && (!readerId || record.dreamReaders.includes(readerId))).map(record => ({ id: record.id, text: record.text }));
    const ids = new Set(lines.map(line => line.id));
    const links = data.links.filter(link => ids.has(link.from) && ids.has(link.to)).map(({ from, to, relation }) => ({ from, to, relation }));
    return { lines, links };
  }
  // A single-use, in-process permission for one dialog call to read another
  // member's chosen lines. It cannot come from a tool, a request or a file:
  // only the object this returns works, once, and sharing is checked again.
  const grants = new Map();
  let audit = () => {};
  const refuse = (dialogId, reason, status = 403) => { audit({ dialogId, outcome: 'refused', reason }); return error(reason, status); };
  async function issueDialogGrant({ readerId, ownerId, ids, dialogId }) {
    const open = new Set((await shareableParts(ownerId, readerId)).lines.map(line => line.id));
    if (!readerId || readerId === ownerId || !ids.length || ids.some(id => !open.has(id))) throw refuse(dialogId, 'These lines are not shared with that member.');
    const grant = Object.freeze({ dialogId });
    grants.set(grant, { readerId, ownerId, ids: [...ids], dialogId, expiresAt: Date.now() + 5 * 60_000, used: false });
    audit({ dialogId, outcome: 'issued', readerId, ownerId, ids: [...ids] });
    return grant;
  }
  async function useDialogGrant(grant) {
    const held = grants.get(grant);
    if (!held) throw refuse(grant?.dialogId || '', 'That is not a grant this Squad issued.');
    if (held.used || Date.now() > held.expiresAt) throw refuse(held.dialogId, 'This grant was already used or has expired.');
    held.used = true;
    const lines = (await shareableParts(held.ownerId, held.readerId)).lines;
    const chosen = held.ids.map(id => lines.find(line => line.id === id));
    if (chosen.some(line => !line)) throw refuse(held.dialogId, 'These lines are not shared with that member any more.');
    audit({ dialogId: held.dialogId, outcome: 'used', readerId: held.readerId, ownerId: held.ownerId, ids: held.ids });
    return chosen;
  }
  async function removeLink(id) { return mutate(saved => { saved.links = saved.links.filter(item => item.id !== id); return { id }; }); }
  return { shareableParts, issueDialogGrant, useDialogGrant, onDialogGrant: fn => { audit = typeof fn === 'function' ? fn : () => {}; }, list, get, remember, update, forget, unforget, putBack, forgottenContext: id => forgotten.get(id), shareWithChannel, bulk, combine, workLines, curate, group, removeGroup, updateSettings, share, relate, removeLink,
    invalidate: () => { collection = undefined; },
    settings: async () => (await state()).settings,
    reindex: async () => { const data = await collect(); return index(data.records); },
    close: () => vectors.close() };
}
