import { calledByMember } from '../ownership/caller-process.mjs';
import { createMember } from './operator-members.route.mjs';

export const name = 'teammate-suggestions';
const base = '/api/teammate-suggestions';

export async function handle(req, res, url, ctx) {
  if (url.pathname !== base && !url.pathname.startsWith(base + '/')) return false;
  const service = ctx.teammateSuggestions;
  const choice = url.pathname.match(/^\/api\/teammate-suggestions\/([a-f0-9-]{36})\/(accept|dismiss)$/);
  try {
    if (!service) throw Object.assign(new Error('Teammate suggestions are unavailable.'), { status: 503 });
    // Members may submit a draft only through their authenticated MCP turn.
    // Approval, settings and private evidence belong to the owner.
    if (await calledByMember(req)) throw Object.assign(new Error('Only the person can review teammate suggestions.'), { status: 403 });
    let data;
    if (url.pathname === base && req.method === 'GET') data = await service.snapshot();
    else if (url.pathname === base && req.method === 'PATCH') {
      data = await service.setEnabled((await ctx.readBody(req))?.enabled);
    } else if (url.pathname === base + '/scan' && req.method === 'POST') data = await service.scan();
    else if (choice && req.method === 'POST') {
      const input = choice[2] === 'accept' ? await ctx.readBody(req) : {};
      data = await service.decide(choice[1], choice[2], input, approved => createMember(ctx, approved, { suggested: true }));
    } else return false;
    ctx.json(res, 200, { success: true, data });
  } catch (error) {
    ctx.json(res, error.status || 400, { success: false, error: error.message });
  }
  return true;
}
