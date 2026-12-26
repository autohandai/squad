// Changes a member asked to make that wait for the person (ADR-0357).
//
// A member without permission to manage the team asks first. The question
// shows in the live reply for fifteen seconds, because the engine's own tool
// timeout is short; after that it used to be dropped, so an answer a moment
// later did nothing. It now waits in Inbox instead, for a week. Allowing it
// there runs the same tool with the same arguments through the same checks:
// a block, a removed member, a stale revision or a folder outside the
// member's own still refuses it. Kept on disk, so a restart loses nothing.

import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { readPersistentJson, writePersistentJson } from '../persistent-json.mjs';

const WEEK = 7 * 24 * 60 * 60_000;
const PER_MEMBER = 10;
const DECIDED_KEPT = 50;
const fail = (message, status = 409) => Object.assign(new Error(message), { status });
const words = (tool) => String(tool || '').replace(/^squad_/, '').replaceAll('_', ' ');
const digestOf = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const pending = (item) => item.status === 'pending';

/** What a request reads as on its Inbox row and in list_pending_approvals. */
export function requestSummary({ toolName, args = {}, beyond = '' }, nameOf = () => '') {
  const target = args.member_id ? nameOf(args.member_id) || args.member_id : args.name || args.title || '';
  return `${words(toolName).replace(/^./, (letter) => letter.toUpperCase())}${target ? `: ${target}` : ''}${beyond ? ` (grants ${beyond})` : ''}`;
}

function shown(item) {
  return { id: item.id, memberId: item.memberId, memberName: item.memberName, toolName: item.toolName, summary: item.summary, args: item.args, beyond: item.beyond, status: item.status, createdAt: item.createdAt, expiresAt: new Date(Date.parse(item.createdAt) + WEEK).toISOString(), ...(item.decidedAt ? { decidedAt: item.decidedAt, result: item.result || '' } : {}) };
}

export function createMemberRequests({ stateDir, members, apply, assertCurrent = () => {}, emit = () => {}, clock = Date.now }) {
  const file = join(stateDir, 'member-requests.json');
  let tail = Promise.resolve();
  // One writer, so two windows cannot allow the same request twice.
  function transact(work) {
    const result = tail.then(async () => {
      assertCurrent();
      const state = await readPersistentJson(file, { items: [] });
      const before = JSON.stringify(state);
      for (const item of state.items) if (pending(item) && clock() - Date.parse(item.createdAt) >= WEEK) Object.assign(item, { status: 'expired', args: {}, decidedAt: new Date(clock()).toISOString(), result: 'No answer in seven days.' });
      const decided = state.items.filter((item) => !pending(item)).slice(0, DECIDED_KEPT);
      state.items = state.items.filter((item) => pending(item) || decided.includes(item));
      const save = async () => { assertCurrent(); await writePersistentJson(file, state); emit('member.requests.changed', {}); };
      try { return await work(state, save); }
      finally { if (JSON.stringify(state) !== before) await save(); }
    });
    tail = result.catch(() => {});
    return result;
  }

  return {
    list: ({ memberId = '', all = false } = {}) => transact((state) => state.items.filter((item) => (all || pending(item)) && (!memberId || item.memberId === memberId)).map(shown)),

    /** Keep a request the person has not answered. The same one asked again is the same row. */
    add: ({ memberId, workspace = '', toolName, args, beyond = '' }) => transact(async (state) => {
      // A retry often carries a new request_id; it is still the same change.
      const { request_id: _requestId, ...change } = args || {};
      const digest = digestOf([memberId, toolName, change]);
      const waiting = state.items.find((item) => pending(item) && item.digest === digest);
      if (waiting) return shown(waiting);
      if (state.items.filter((item) => pending(item) && item.memberId === memberId).length >= PER_MEMBER) throw fail(`Not applied: ${PER_MEMBER} of your requests already wait for the person in Inbox. Leave the rest until they are answered.`, 429);
      const roster = await members();
      const nameOf = (id) => roster.find((member) => member.id === id)?.name || '';
      const item = { id: randomUUID(), memberId, memberName: nameOf(memberId) || memberId, workspace, toolName, args, beyond, digest, summary: requestSummary({ toolName, args, beyond }, nameOf).slice(0, 300), status: 'pending', createdAt: new Date(clock()).toISOString() };
      state.items.unshift(item);
      emit('member.request.pending', { memberId, requestId: item.id, summary: item.summary });
      return shown(item);
    }),

    decide: (id, action) => transact(async (state, save) => {
      const item = state.items.find((row) => row.id === id);
      if (!item || !pending(item)) throw fail('This request is no longer waiting. Refresh Inbox.', 410);
      if (!['allow', 'deny'].includes(action)) throw fail('Choose allow or deny.', 400);
      const done = (status, result = '') => Object.assign(item, { status, result: String(result).slice(0, 400), args: {}, decidedAt: new Date(clock()).toISOString() });
      if (action === 'deny') { done('denied', 'The person denied this.'); return shown(item); }
      // Marked before it runs: a crash in the middle leaves it unknown and
      // closed, never a second run of a change that may have happened.
      const request = structuredClone(item);
      done('unknown', 'Squad stopped while applying this. Check whether it happened before asking again.');
      await save();
      try {
        await apply(request);
        done('allowed', 'Done.');
      } catch (error) {
        done('failed', error?.message || error);
        throw fail(`Not applied: ${error?.message || error}`, error?.status || 409);
      }
      return shown(item);
    }),
  };
}
