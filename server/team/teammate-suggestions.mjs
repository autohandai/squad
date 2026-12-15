import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';

import { uniqueName } from '../../src/lib/teams.js';
import { looksSecret } from './store.mjs';
import { isPlaceholderName, PROFILE_LIMITS } from '../../src/lib/member-shaping.js';
import { readPersistentJson, writePersistentJson } from '../persistent-json.mjs';
import { RUN_HISTORY_LIMIT } from '../runs/history.mjs';
import { DAY, repeatedWork, roleKey } from './repeated-work.mjs';

const capacity = 3;
const text = max => z.string().trim().min(1).max(max).transform(s => s.replace(/\s+/g, ' '));
const profile = z.object({
  name: text(PROFILE_LIMITS.name).refine(s => !isPlaceholderName(s) && s.split(' ').length <= 3),
  role: text(PROFILE_LIMITS.role).refine(s => Boolean(roleKey(s))),
  description: text(PROFILE_LIMITS.description),
}).strict();
const suggestion = profile.partial({ name: true }).extend({ reason: text(300) }).strict();
const fail = (message, status = 409) => Object.assign(new Error(message), { status });
function validated(schema, args, message) {
  const result = schema.safeParse(args);
  if (!result.success) throw fail(message, 400);
  if (Object.values(result.data).some(looksSecret)) throw fail('Remove credentials and private keys from the suggestion.', 400);
  return result.data;
}
const pending = item => item.status === 'pending';
const date = ms => new Date(ms).toISOString();
const same = (a, b) => roleKey(a) === roleKey(b);
const covers = (roster, role) => roster.some(member => same(member.role, role));
const fresh = (state, role) => state.items.every(item => !same(item.role, role));
function draft(state, roster, now, fields) {
  const taken = [...roster, ...state.items.filter(pending)].map(member => member.name);
  const base = fields.name || 'Robin';
  let name = uniqueName(base, taken);
  if (name.length > PROFILE_LIMITS.name || name.split(' ').length > 3) {
    name = uniqueName(base.split(' ')[0].slice(0, PROFILE_LIMITS.name - 4), taken);
  }
  const item = { ...fields, id: randomUUID(), name, status: 'pending', createdAt: date(now) };
  state.items.unshift(item);
  return item;
}

function prune(state, roster, now) {
  state.items = state.items.filter(item => {
    if (!pending(item)) return Date.parse(item.until) > now;
    if (covers(roster, item.role) || now - Date.parse(item.lastAt || item.createdAt) >= 14 * DAY) return false;
    return !item.memberId || roster.some(member => member.id === item.memberId);
  });
}

function view(state) {
  return { enabled: state.enabled, lastCheckedAt: state.lastCheckedAt, suggestions: state.items.filter(pending) };
}

// One writer per owner dataset. Serialise both sources and all decisions so
// two windows cannot consume the same draft or race a background check.
export function createTeammateSuggestions({ stateDir, runs, members, assertCurrent, emit,
  clock = Date.now, onError = () => {} }) {
  const file = join(stateDir, 'teammate-suggestions.json');
  let tail = Promise.resolve();
  let periodic, deferred;
  function transact(fn) {
    const result = tail.then(async () => {
      assertCurrent();
      const state = await readPersistentJson(file, { enabled: true, lastCheckedAt: '', items: [] });
      const before = JSON.stringify(state);
      const roster = (await members()).filter(member => !member.removed);
      const now = clock();
      prune(state, roster, now);
      assertCurrent();
      const value = await fn(state, roster, now);
      assertCurrent();
      if (JSON.stringify(state) !== before) {
        await writePersistentJson(file, state);
        assertCurrent();
        emit('teammate.suggestions.changed', {});
      }
      return value;
    });
    tail = result.catch(() => {});
    return result;
  }

  function assignments(roster, now) {
    const history = Array.from(runs.values()).slice(-RUN_HISTORY_LIMIT);
    return repeatedWork(history, new Set(roster.map(member => member.id)), now);
  }

  const scan = () => transact((state, roster, now) => {
    if (!state.enabled) return view(state);
    const patterns = assignments(roster, now);
    state.items = state.items.filter(item => !pending(item) || item.source !== 'activity' ||
      patterns.some(pattern => same(item.role, pattern.role)));
    for (const pattern of patterns) {
      const existing = state.items.find(item => same(item.role, pattern.role));
      if (existing) {
        if (pending(existing) && existing.source === 'activity') {
          Object.assign(existing, pattern, { name: existing.name });
        }
        continue;
      }
      if (covers(roster, pattern.role) || state.items.filter(pending).length >= capacity) continue;
      draft(state, roster, now, { ...pattern, source: 'activity' });
    }
    state.lastCheckedAt = date(now);
    return view(state);
  });

  const propose = (memberId, args, assertSession) => transact((state, roster, now) => {
    assertSession();
    const member = roster.find(row => row.id === memberId);
    if (!member) throw fail('This member is no longer available.', 403);
    if (!state.enabled) throw fail('Teammate suggestions are off in Self-improvement.', 403);
    const input = validated(suggestion, args, 'Supply a short role, responsibility and reason, with an optional first name.');
    const { role } = input;
    if (covers(roster, role)) return { status: 'covered', message: 'An existing teammate covers this role. Check squad_team before delegating.' };
    if (!fresh(state, role)) return { status: 'already_considered', message: 'This role is already under review or was recently considered. Do not propose it again.' };
    if (state.items.filter(pending).length >= capacity || state.items.some(item => item.memberId === memberId && now - Date.parse(item.createdAt) < DAY)) {
      return { status: 'deferred', message: 'No suggestion added. Leave the current decisions with the person.' };
    }
    const item = draft(state, roster, now, { ...input, source: 'member', memberId, memberName: member.name });
    return { status: 'proposed', id: item.id, message: 'Suggested in Inbox for the person to review. No member was created. Continue your current assignment.' };
  });

  const decide = (id, action, input, create) => transact(async (state, roster, now) => {
    const item = state.items.find(row => row.id === id);
    if (action === 'accept' && item?.status === 'accepted') return { ...view(state), memberId: item.createdId };
    if (!item || !pending(item)) throw fail('This suggestion is no longer pending. Refresh Inbox.');
    let createdId;
    if (action === 'accept') {
      // The evidence can age out, or a person can delete history while a
      // window is reviewing it. Retire the row and publish that change.
      if (state.enabled && item.source === 'activity' &&
          !assignments(roster, now).some(pattern => same(pattern.role, item.role))) {
        state.items.splice(state.items.indexOf(item), 1);
        return null;
      }
      const approved = validated(profile, input, 'Enter a short name, a role and the work this member will own.');
      if (covers(roster, approved.role)) throw fail('A member already covers this role. Review the squad before adding another.');
      if (roster.some(member => member.name.toLowerCase() === approved.name.toLowerCase())) throw fail('This name is taken. Choose another name.');
      assertCurrent();
      // The normal creation path derives a stable ID from this request. A
      // retry after a crash between these two writes cannot create a twin.
      const member = await create({ ...approved, request_id: 'suggestion-' + id });
      createdId = member.id;
    } else if (action !== 'dismiss') throw fail('Unknown suggestion decision.', 400);
    // Erase the original explanation when the owner has decided.
    state.items[state.items.indexOf(item)] = {
      id, role: item.role, memberId: item.memberId, createdAt: item.createdAt, createdId,
      status: createdId ? 'accepted' : 'dismissed', until: date(now + 30 * DAY),
    };
    return { ...view(state), memberId: createdId };
  }).then(result => {
    if (!result) throw fail('The original work is no longer in recent history. Check Inbox for current suggestions.');
    return result;
  });

  // Run in the long-lived owner worker, including while no window is open.
  const check = () => void scan().catch(onError);
  const schedule = () => {
    if (!periodic || deferred) return;
    deferred = setTimeout(() => { deferred = null; check(); }, 1500);
    deferred.unref?.();
  };
  return {
    snapshot: () => transact(state => view(state)),
    setEnabled: enabled => transact(state => {
      if (typeof enabled !== 'boolean') throw fail('Choose on or off.', 400);
      state.enabled = enabled;
      return view(state);
    }),
    propose, decide, scan, schedule,
    start() {
      if (periodic) return;
      periodic = setInterval(check, 30 * 60_000);
      periodic.unref?.();
      schedule();
    },
    stop() {
      clearInterval(periodic);
      clearTimeout(deferred);
      periodic = deferred = null;
      return tail;
    },
  };
}
