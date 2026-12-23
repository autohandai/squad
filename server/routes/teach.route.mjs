// /api/teach — teach a task by doing it once in a browser (ADR-0351).
// Everything that shows or changes a recording is a POST: reads are open to
// any program on this computer, and a recording holds what the person typed.
import { join } from 'node:path';
import { calledByMember } from '../ownership/caller-process.mjs';
import { isRemoteTransport } from '../remote/auth.mjs';
import { createTeaching } from '../teach/session.mjs';

export const name = 'teach';
let teaching = null;
const service = ctx => teaching ||= createTeaching({ skillsDir: join(ctx.squadStateDir, 'skills'), headless: process.env.AUTOHAND_SQUAD_TEACH_HEADLESS === '1' });
export function init(ctx) { service(ctx); process.once('exit', () => teaching?.stop()); }

export async function handle(req, res, url, ctx) {
  if (url.pathname !== '/api/teach' && !url.pathname.startsWith('/api/teach/')) return false;
  const answer = data => { ctx.json(res, 200, { success: true, data }); return true; };
  try {
    const teach = service(ctx);
    if (url.pathname === '/api/teach' && req.method === 'GET') return answer(teach.available());
    const action = url.pathname.slice('/api/teach/'.length);
    if (req.method !== 'POST' || !['start', 'status', 'finish', 'cancel', 'save'].includes(action)) { ctx.json(res, 405, { success: false, error: 'Unsupported teaching request.' }); return true; }
    if (isRemoteTransport(req) || (action !== 'status' && await calledByMember(req))) throw Object.assign(new Error('Only you can teach a task, in Squad on this computer.'), { status: 403 });
    const body = await ctx.readBody(req) || {};
    if (action === 'start') return answer(await teach.start({ address: body.address, replace: body.replace === true }));
    if (action === 'save') {
      const saved = await teach.save(body.id, body);
      ctx.logEvent?.(ctx.SEVERITY?.INFO, `Saved the taught task ${saved.skill}`, { 'event.name': 'teach.saved' });
      return answer(saved);
    }
    return answer(await teach[action](body.id));
  } catch (error) {
    ctx.json(res, error.status || 500, { success: false, error: error.message, ...(error.code === 'teach_running' ? { code: error.code } : {}) }); return true;
  }
}
