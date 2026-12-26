// What just happened, for a connected app that would otherwise keep asking
// (ADR-0359): work that finished and things that need the person.
//
//   GET /api/squad-events?since=&member=&kinds=&wait=
//
// `since` is the cursor of the last answer; without it the answer is only the
// current cursor, so an app hears about what happens from now on. `wait` (up
// to 25 s) holds the answer until something matches.
import { randomUUID } from 'node:crypto';

export const name = 'squad-events';
const KEPT = 500, MAX_WAIT_MS = 25_000, MAX_WAITING = 32;
const clip = (value, limit) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
const outcome = (status) => (['done', 'completed'].includes(status) ? 'completed' : ['cancelled', 'stopped'].includes(status) ? 'stopped' : 'failed');

/** The bridge's own events, in the few words an app needs. `null` is not for apps. */
export const translate = {
  'queue.finished': (event, { queueItem }) => { const item = queueItem?.(event.itemId); return { kind: 'finished', what: item?.workTaskId ? 'task' : 'message', id: item?.workTaskId || event.itemId, message_id: event.itemId, outcome: outcome(event.status), summary: event.preview }; },
  // A chat turn is told once, by its queue entry or its own reply.
  'run.finished': (event, { runs }) => (event.quiet || event.routine || runs?.get(event.runId)?.kind === 'chat' ? null : { kind: 'finished', what: 'run', id: event.runId, outcome: outcome(event.status), summary: event.title }),
  'goal.finished': (event) => ({ kind: 'finished', what: 'goal', id: event.goal?.id, outcome: outcome(event.goal?.status), summary: event.goal?.title || event.goal?.summary }),
  'routine.finished': (event) => ({ kind: 'finished', what: 'routine', id: event.routineId, run_id: event.runId, outcome: outcome(event.status), summary: `${event.routineTitle || ''}: ${event.preview || ''}` }),
  'workflow.finished': (event) => ({ kind: 'finished', what: 'workflow', id: event.runId, outcome: outcome(event.status), summary: event.workflowName }),
  'permission.pending': (event) => ({ kind: 'needs_you', what: 'permission', id: event.requestId, summary: `${event.tool}: ${event.description || ''}` }),
  'question.pending': (event) => ({ kind: 'needs_you', what: 'question', id: event.requestId, summary: event.question }),
  'member.request.pending': (event) => ({ kind: 'needs_you', what: 'change', id: event.requestId, summary: event.summary }),
  'approval.pending': (event) => ({ kind: 'needs_you', what: 'workflow', id: event.runId, summary: `Continue ${event.workflowName}` }),
  'folder.request.pending': (event) => ({ kind: 'needs_you', what: 'folder', id: event.folder, summary: `Use ${event.folder}` }),
  'handoff.pending': (event) => ({ kind: 'needs_you', what: 'handoff', id: event.handoffId || event.taskId || '', summary: event.title || event.reason || 'A handoff waits' }),
  // That something is needed and by whom: never a value or a field.
  'vault.request.pending': (event) => ({ kind: 'needs_you', what: event.type === 'payment' ? 'payment' : 'secret', id: event.requestId, summary: event.type === 'payment' ? 'A payment waits' : 'A secret is needed' }),
};

export function createEventFeed({ boot = randomUUID().slice(0, 8), context = {}, clean = (text) => text, now = () => new Date().toISOString() } = {}) {
  let rows = [], sequence = 0; const waiting = new Set();
  const cursor = () => `${boot}.${sequence}`;
  return {
    cursor,
    note(event) {
      const said = translate[event?.name]?.(event, context);
      if (!said) return;
      rows.push({ sequence: ++sequence, at: event.at || now(), member_id: event.memberId || said.member_id || '', ...said, summary: clean(clip(said.summary, 300)) });
      rows = rows.slice(-KEPT);
      for (const wake of [...waiting]) wake();
    },
    read({ since = '', member = '', kinds = [] } = {}) {
      if (!since) return { cursor: cursor(), events: [] };
      const [from, at] = String(since).split('.'), after = Number(at);
      // Squad restarted, or more happened than is kept: say so, don't guess.
      const restarted = from !== boot || !Number.isInteger(after), start = restarted ? 0 : after;
      const missed = restarted || (rows.length > 0 && rows[0].sequence > start + 1);
      return { cursor: cursor(), events: rows.filter((row) => row.sequence > start && (!member || row.member_id === member) && (!kinds.length || kinds.includes(row.kind))).map(({ sequence: _sequence, ...row }) => row), ...(missed ? { missed: true } : {}) };
    },
    async wait(query, { timeoutMs, signal }) {
      let answer = this.read(query);
      if (answer.events.length || answer.missed || timeoutMs <= 0 || !query.since) return answer;
      if (waiting.size >= MAX_WAITING) throw Object.assign(new Error('Too many apps are already waiting for events.'), { status: 429 });
      const deadline = Date.now() + timeoutMs;
      while (!answer.events.length && Date.now() < deadline && !signal?.aborted) {
        await new Promise((done) => {
          const end = () => { clearTimeout(timer); waiting.delete(end); signal?.removeEventListener('abort', end); done(); };
          const timer = setTimeout(end, deadline - Date.now()); timer.unref?.();
          waiting.add(end); signal?.addEventListener('abort', end, { once: true });
        });
        answer = this.read(query);
      }
      return answer;
    },
  };
}

let feed = null;
export async function init(ctx) {
  if (feed || !ctx.events?.on) return;
  const [{ redactSecrets }, { taskQueue }] = await Promise.all([import('../control-plane/control-plane.mjs'), import('./queues.route.mjs')]);
  feed = createEventFeed({ clean: redactSecrets, context: { runs: ctx.runs, queueItem: (id) => { try { return taskQueue().queue.items.get(id); } catch { return null; } } } });
  ctx.events.on('*', (event) => feed.note(event));
}

export async function handle(req, res, url, ctx) {
  if (url.pathname !== '/api/squad-events' || req.method !== 'GET') return false;
  if (!feed) { ctx.json(res, 503, { success: false, error: 'Events are not ready yet.' }); return true; }
  const gone = new AbortController();
  res.once('close', () => gone.abort());
  try {
    const query = { since: String(url.searchParams.get('since') || '').slice(0, 60), member: String(url.searchParams.get('member') || ''), kinds: String(url.searchParams.get('kinds') || '').split(',').filter(Boolean) };
    const data = await feed.wait(query, { timeoutMs: Math.min(Math.max(Number(url.searchParams.get('wait')) || 0, 0), MAX_WAIT_MS), signal: gone.signal });
    if (!gone.signal.aborted) ctx.json(res, 200, { success: true, data });
  } catch (error) { if (!gone.signal.aborted) ctx.json(res, error.status || 400, { success: false, error: error.message }); }
  return true;
}
