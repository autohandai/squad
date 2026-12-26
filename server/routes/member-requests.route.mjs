// Changes members asked for that wait in Inbox (ADR-0357).
//
//   GET  /api/member-requests                 { requests } still waiting
//   POST /api/member-requests/:id/allow|deny  the person's answer
import { calledByMember } from '../ownership/caller-process.mjs';

export const name = 'member-requests';
const base = '/api/member-requests';

export async function handle(req, res, url, ctx) {
  if (url.pathname !== base && !url.pathname.startsWith(`${base}/`)) return false;
  const choice = url.pathname.match(/^\/api\/member-requests\/([a-f0-9-]{36})\/(allow|deny)$/);
  try {
    if (!ctx.memberRequests) throw Object.assign(new Error('Member requests are unavailable.'), { status: 503 });
    // The member that asked must not be the one that answers (ADR-0303).
    if (await calledByMember(req)) throw Object.assign(new Error('Only the person can review what members ask for. Use squad_requests to see your own.'), { status: 403 });
    let data;
    if (url.pathname === base && req.method === 'GET') data = { requests: await ctx.memberRequests.list() };
    else if (choice && req.method === 'POST') data = await ctx.memberRequests.decide(choice[1], choice[2]);
    else return false;
    ctx.json(res, 200, { success: true, data });
  } catch (error) { ctx.json(res, error.status || 400, { success: false, error: error.message }); }
  return true;
}
