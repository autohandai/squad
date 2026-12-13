import { MEMBER_PROFILE_FIELDS, memberProfileRevision } from '../../src/lib/member-shaping.js';
import { calledByMember } from '../ownership/caller-process.mjs';
import { RemoteError, proxyJson, resolveRemote } from './remote.route.mjs';

export const name = 'agent-channels';
export async function init(ctx) {
  try { await ctx.agentChannelActions.recover(); }
  catch (error) {
    // A damaged history must not unload these routes: the browser needs their
    // 409 explanation, not a 404. Interrupted purposes are recovered on the
    // next boot after the saved file is restored.
    const message = `agent channels: startup recovery skipped: ${error.message}`;
    if (ctx.logEvent && ctx.SEVERITY) ctx.logEvent(ctx.SEVERITY.WARN, message, { 'event.name': 'agent_channels.recovery_skipped' });
    else console.warn(message);
  }
}

export async function handle(req, res, url, ctx) {
  if (url.pathname === '/api/channels/events' && req.method === 'GET') {
    const stream = ctx.startEventStream(res);
    const changed = () => stream.send('changed');
    ctx.events.on('channels.changed', changed);
    stream.send('changed');
    res.on('close', () => { ctx.events.off('channels.changed', changed); });
    return true;
  }
  if (url.pathname === '/api/channel-actions' && req.method === 'GET') {
    try { ctx.json(res, 200, { success: true, data: await ctx.agentChannelActions.list() }); }
    catch (error) { ctx.json(res, error.status || 500, { success: false, error: error.message }); }
    return true;
  }
  const access = url.pathname.match(/^\/api\/members\/([^/]+)\/channel-access$/);
  const decision = url.pathname.match(/^\/api\/channel-actions\/([^/]+)\/(approve|decline)$/);
  if (!(access && ['GET', 'PUT'].includes(req.method)) && !(decision && req.method === 'POST')) return false;
  try {
    if (access && req.method === 'PUT' && await calledByMember(req)) throw Object.assign(new Error('Only you can change a member\'s settings. A member\'s own processes can\'t; use Squad, or the member\'s tools.'), { status: 403 });
    // A member proposes a channel action; only the person decides it (ADR-0303).
    if (decision && await calledByMember(req)) throw Object.assign(new Error('Only you can approve or decline a member\'s proposal. A member\'s own processes can\'t; decide it in Squad.'), { status: 403 });
    if (access) {
      const remote = await resolveRemote(ctx, decodeURIComponent(access[1]), { req });
      if (remote) {
        const data = req.method === 'GET'
          ? await proxyJson(remote, url.pathname)
          : await proxyJson(remote, url.pathname, await ctx.readBody(req), { method: 'PUT' });
        ctx.json(res, 200, { success: true, data });
        return true;
      }
      if (req.method === 'GET') {
        // What this computer has saved, with its revision: a window on another
        // computer reads it before editing, so it can't save over something
        // newer (ADR-0299). The same fields a save answers with.
        const id = decodeURIComponent(access[1]);
        const saved = await ctx.agentChannelActions.memberAccess(id);
        const agent = saved?.removed ? null : saved?.agent;
        ctx.json(res, 200, { success: true, data: { memberId: id, saved: Boolean(agent), profileRevision: agent ? memberProfileRevision(agent) : null,
          profile: agent ? Object.fromEntries(MEMBER_PROFILE_FIELDS.filter(key => key in agent).map(key => [key, agent[key]])) : {} } });
        return true;
      }
    }
    const data = access
      ? await ctx.agentChannelActions.setAccess(decodeURIComponent(access[1]), await ctx.readBody(req), { person: true })
      : await ctx.agentChannelActions.decide(decodeURIComponent(decision[1]), decision[2] === 'approve');
    ctx.json(res, 200, { success: true, data });
  } catch (error) {
    // A save the other computer refused reads the same as one refused here.
    const message = error instanceof RemoteError && error.status === 409 ? error.reason : error.message;
    ctx.json(res, error.status || 500, { success: false, error: message });
  }
  return true;
}
