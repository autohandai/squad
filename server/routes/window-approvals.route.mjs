// Decisions only the Squad window keeps: folder requests and handoffs
// (ADR-0356). They live in the window's own storage, so it leaves a copy here
// for whoever asks what is waiting for the person.
//
//   GET /api/window-approvals   { folders, handoffs, updatedAt }
//   PUT /api/window-approvals   the window's current lists, replacing the last
import { join } from 'node:path';
import { readPersistentJson, writePersistentJson } from '../persistent-json.mjs';
import { calledByMember } from '../ownership/caller-process.mjs';

export const name = 'window-approvals';
const path = '/api/window-approvals';
const LIMIT = 100;
const text = (value, limit) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
const rows = (list, shape) => (Array.isArray(list) ? list : []).slice(0, LIMIT).map(shape).filter((row) => row.id && row.memberId);

export const normalizeWindowApprovals = (input) => ({
  folders: rows(input?.folders, (row) => ({ id: text(row?.id, 200), memberId: text(row?.memberId, 200), folder: text(row?.folder, 1000), prompt: text(row?.prompt, 200), createdAt: text(row?.createdAt, 40) })),
  handoffs: rows(input?.handoffs, (row) => ({ id: text(row?.id, 400), memberId: text(row?.memberId, 200), title: text(row?.title, 200), detail: text(row?.detail, 300), createdAt: text(row?.createdAt, 40) })),
});

export async function handle(req, res, url, ctx) {
  if (url.pathname !== path) return false;
  const file = join(ctx.squadStateDir, 'window-approvals.json');
  try {
    if (req.method === 'GET') { ctx.json(res, 200, { success: true, data: await readPersistentJson(file, { folders: [], handoffs: [], updatedAt: '' }) }); return true; }
    if (req.method !== 'PUT') return false;
    // A member must not write what the person appears to be asked.
    if (await calledByMember(req)) throw Object.assign(new Error('Only the Squad window reports what waits in it.'), { status: 403 });
    const data = { ...normalizeWindowApprovals(await ctx.readBody(req)), updatedAt: new Date().toISOString() };
    await writePersistentJson(file, data);
    ctx.json(res, 200, { success: true, data });
  } catch (error) { ctx.json(res, error.status || 400, { success: false, error: error.message }); }
  return true;
}
