// Extra sign-ins for Claude Code and Codex, and the browser sign-in for each
// (ADR-0348). "default" is the person's own ~/.claude or ~/.codex: its sign-in
// starts here too, because the ownership broker keeps /api/harnesses/login for
// the Autohand account alone and refused both engines there.
import { ACCOUNT_ENGINES } from '../harness/accounts.mjs';
import { publicReadiness } from '../harness/index.mjs';

export const name = 'engine-accounts';
const PATH = /^\/api\/engine-accounts\/(claude|codex)\/(default|[a-f0-9]{16})(\/sign-in)?$/;

export async function handle(req, res, url, ctx) {
  if (url.pathname !== '/api/engine-accounts' && !url.pathname.startsWith('/api/engine-accounts/')) return false;
  const ok = (data, status = 200) => { ctx.json(res, status, { success: true, data }); return true; };
  try {
    if (url.pathname === '/api/engine-accounts') {
      if (req.method === 'GET') {
        const refresh = url.searchParams.get('refresh') === '1';
        const engines = await Promise.all(ACCOUNT_ENGINES.map(async (engine) => {
          const readiness = await ctx.detectEngine(engine, '', { refresh });
          return { ...publicReadiness(readiness), accounts: await ctx.engineAccounts.statuses(engine, readiness.executablePath, { refresh }) };
        }));
        return ok({ engines });
      }
      if (req.method === 'POST') return ok(await ctx.engineAccounts.add(await ctx.readBody(req)), 201);
      return false;
    }
    const match = PATH.exec(url.pathname);
    if (!match) return false;
    const [, engine, id, signIn] = match;
    const account = id === 'default' ? '' : id;
    if (account && !ctx.engineAccounts.name(engine, account)) throw Object.assign(new Error('That account is not on this computer.'), { status: 404 });
    if (signIn) {
      if (req.method === 'POST') {
        const readiness = await ctx.detectEngine(engine, account);
        return ok(ctx.harnessLogins.start(engine, { executable: readiness.executablePath || '', account, env: ctx.engineAccounts.context(engine, account).env, cwd: ctx.squadStateDir }));
      }
      if (req.method === 'GET') {
        const flow = ctx.harnessLogins.status(engine, account);
        const readiness = flow.state === 'done' ? await ctx.detectEngine(engine, account, { refresh: true }) : null;
        if (readiness && account) await ctx.engineAccounts.statuses(engine, readiness.executablePath, { refresh: true });
        return ok({ ...flow, readiness: publicReadiness(readiness) });
      }
      if (req.method === 'DELETE') return ok({ cancelled: ctx.harnessLogins.cancel(engine, account) });
      return false;
    }
    if (!account) return false;
    if (req.method === 'PATCH') return ok(await ctx.engineAccounts.rename(engine, account, (await ctx.readBody(req)).name));
    if (req.method === 'DELETE') {
      ctx.harnessLogins.cancel(engine, account);
      const { executablePath = '' } = await ctx.detectEngine(engine, '');
      await ctx.engineAccounts.remove(engine, account, { executable: executablePath });
      return ok({ removed: true });
    }
    return false;
  } catch (error) {
    ctx.json(res, error.status || 400, { success: false, error: error.message });
    return true;
  }
}
