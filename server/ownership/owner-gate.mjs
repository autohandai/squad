// Who may change things (ADR-0305). The broker reads the daemon's keys from
// its stdin, takes every caller for one of: owner (Squad's window, with the
// owner key), internal (the worker itself), mcp (an MCP client's token),
// remote (a served bearer), local (only the public context id), and lets a
// write through only when its caller may make it.
import { execFile } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';

export const OWNER_HEADER = 'x-squad-owner';
export const NATIVE_HEADER = 'x-squad-native-grant';
/** Set by the broker only: the native key matched, so Squad's own app asked. */
export const NATIVE_CONFIRMED_HEADER = 'x-squad-native-confirmed';
/** Set by the broker only: how this bridge decides (`enforce`, `dev`, `legacy`, `locked`). */
export const GATE_HEADER = 'x-squad-gate';

export const sameSecret = (presented, expected) => {
  const left = Buffer.from(String(presented || '')), right = Buffer.from(String(expected || ''));
  return right.length > 0 && left.length === right.length && timingSafeEqual(left, right);
};

/** Running from inside an app bundle: a signed build never trusts the context id. */
export const isBundledRuntime = root => /\.app\/Contents\//.test(`${String(root || '').replace(/\\/g, '/')}/`);

/**
 * Why the bundle this bridge runs from no longer matches its signature, or "".
 * The daemon checks before it starts a bridge; a worker started later loads
 * its code from disk again, and its own calls count as the owner's.
 */
export function bundleProblem(root, { run = execFile } = {}) {
  const bundle = /^(.*\.app)\/Contents\//.exec(`${root}/`)?.[1];
  if (!bundle) return Promise.resolve('');
  return new Promise(done => run('/usr/bin/codesign', ['--verify', '--strict', bundle], { timeout: 60_000 }, error => done(error
    ? 'Squad’s app files were changed after it was signed, so it won’t start its work service. Reinstall Squad from autohand.ai.' : '')));
}

/**
 * `enforce`: the daemon handed over keys. `dev`: a checkout started with
 * AUTOHAND_SQUAD_DEV_OWNER=context (`bun run dev`, checks), trusting the
 * context id as before. `locked`: macOS without keys outside that switch, so
 * nothing but the bridge itself writes, and the window says why. `legacy`:
 * Windows and Linux, which have no signature check yet (ADR-0305).
 */
export function gateMode({ keys, root, env = process.env, platform = process.platform }) {
  if (keys?.owner) return 'enforce';
  if (platform !== 'darwin') return 'legacy';
  if (!isBundledRuntime(root) && env.AUTOHAND_SQUAD_DEV_OWNER === 'context') return 'dev';
  // A portable or server install (the `squad` archive, started by its daemon
  // with the Node beside it): no app, so no key to give, and no seal over its
  // files. It keeps today's rule rather than lock its person out (ADR-0305).
  if (!isBundledRuntime(root) && env.AUTOHAND_SQUAD_APP_STATE_DIR) return 'legacy';
  return 'locked';
}

/** One JSON line on stdin, written by the daemon that started this process. */
export async function readKeysFromStdin(input = process.stdin, { timeoutMs = 5000 } = {}) {
  let text = '';
  const line = await new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error('Squad’s service did not hand over its keys.')), timeoutMs);
    input.setEncoding('utf8');
    input.on('data', chunk => { text += chunk; if (text.includes('\n') || text.length > 4096) { clearTimeout(timer); input.pause(); done(text.split('\n')[0]); } });
    input.on('end', () => { clearTimeout(timer); done(text.split('\n')[0]); });
    input.on('error', error => { clearTimeout(timer); fail(error); });
  });
  input.destroy?.();
  const parsed = JSON.parse(line || '{}');
  const hex = value => (/^[a-f0-9]{64}$/.test(String(value || '')) ? String(value) : '');
  const keys = { owner: hex(parsed.ownerKey), native: hex(parsed.nativeKey) };
  if (!keys.owner || !keys.native) throw new Error('Squad’s service handed over keys in the wrong shape.');
  return keys;
}

// What an MCP token may change (ADR-0305 decision 6): exactly the writes the
// control plane's tools make today (server/control-plane/runtime.mjs,
// management.mjs, ownership-tools.mjs). A route not listed is refused, so a
// new route is the owner's until someone adds it here on purpose. Left out
// on purpose: restoring, resetting or switching the Squad, uploading an
// import, removing a cloud backup; those tools answer with the refusal.
const ID = '[^/]+';
const MCP_ALLOWED = [
  ['POST', '/api/chat'], ['POST', '/api/runs'], ['POST', '/api/attachments'], ['POST', `/api/runs/${ID}/stop`],
  ['POST', `/api/goals/${ID}/(pause|resume|cancel)`],
  ['POST', `/api/queues/${ID}/items`], ['POST', `/api/members/${ID}/stop`],
  ['POST', '/api/channels'], ['PATCH', `/api/channels/${ID}`], ['DELETE', `/api/channels/${ID}`], ['POST', `/api/channels/${ID}/members`], ['PUT', '/api/channels/sync'],
  ['POST', `/api/channels/${ID}/workflows/${ID}/run`],
  ['POST', '/api/group-chats'], ['DELETE', `/api/group-chats/${ID}`], ['POST', `/api/group-chats/${ID}/convert`],
  ['POST', `/api/mail/members/${ID}`], ['PATCH', `/api/mail/members/${ID}`], ['DELETE', `/api/mail/members/${ID}`],
  ['POST', '/api/work/assign'], ['POST', `/api/work/${ID}/(revise|reassign|cancel)`], ['PUT', `/api/control-plane/members/${ID}/runtime`],
  ['POST', '/api/control-plane/members'], ['PATCH', `/api/control-plane/members/${ID}`], ['PATCH', `/api/control-plane/members/${ID}/workspace`], ['POST', `/api/control-plane/members/${ID}/directories`],
  ['POST', '/api/memory'], ['PATCH', `/api/memory/(?!settings$)${ID}`],
  ['POST', '/api/routines'], ['POST', '/api/routines/preview'], ['PATCH', `/api/routines/${ID}`], ['DELETE', `/api/routines/${ID}`], ['POST', `/api/routines/${ID}/run`], ['POST', `/api/routines/${ID}/webhook/rotate`], ['DELETE', `/api/routines/${ID}/webhook`],
  ['PATCH', `/api/notifications/channels/${ID}`], ['PUT', '/api/notifications/settings'],
  ['POST', '/api/feedback/agent'], ['POST', '/api/backups'], ['DELETE', '/api/computer-use/grant'],
  ['POST', '/api/ownership/cloud/backups'], ['POST', '/api/ownership/cloud/downloads'], ['POST', '/api/ownership/cloud/imports'], ['POST', '/api/ownership/cloud/reconnect'], ['POST', '/api/ownership/legacy/preview'],
].map(([method, path]) => [method, new RegExp(`^${path}$`)]);
export const mcpMayWrite = (method, path) => MCP_ALLOWED.some(([allowed, pattern]) => allowed === method && pattern.test(path));

// Writes whose callers carry their own proof or change nothing that matters:
// engine hook forwarders only record runs.
const ANYONE = [/^\/api\/hooks\/(claude|codex)$/, /^\/api\/ownership\/retry$/, /^\/api\/ownership\/pair\/start$/];

const SERVED_WRITES = [['POST', /^\/api\/chat(\/stream)?$/], ['POST', /^\/api\/runs$/], ['POST', /^\/api\/runs\/[^/]+\/stop$/], ['POST', /^\/api\/attachments$/], ['POST', /^\/api\/attachments\/[a-z0-9]{12,32}\/preview$/], ['PUT', /^\/api\/members\/[^/]+\/channel-access$/]];
const SERVED_READS = /^\/api\/(runs(\/[^/]+)?|runtime|members\/presence|members\/[^/]+\/channel-access)$/;
const servedWrite = (method, path) => SERVED_WRITES.some(([allowed, pattern]) => allowed === method && pattern.test(path));
/** A path another computer's token may reach, so its Host may be this computer's name there. */
export const servedPath = (method, path) => (['GET', 'HEAD'].includes(method) ? SERVED_READS.test(path) : servedWrite(method, path));

/** May this caller make this write? `exempt` covers routes with their own token. */
export function writeAllowed({ mode, kind, path, method, exempt = false }) {
  if (['GET', 'HEAD'].includes(method)) return true;
  if (mode === 'legacy' || mode === 'dev') return true;
  if (kind === 'owner' || kind === 'internal' || exempt) return true;
  if (ANYONE.some(pattern => pattern.test(path))) return true;
  // Only the routes a served token reaches: the worker checks the token there.
  // The header alone proves nothing, and the broker answers ownership itself.
  if (kind === 'remote') return servedWrite(method, path);
  if (kind === 'mcp') return mcpMayWrite(method, path);
  return false;
}

/** The refusal, in words the caller can act on. */
export function ownerRequired(req, mode) {
  // Browsers send Origin with every write; scripts and Node's fetch don't.
  const browser = Boolean(req.headers.origin);
  const message = mode === 'locked'
    ? 'Squad’s service started without its key, so nothing can be changed yet. If Squad was just updated, it restarts with its key once running work finishes; otherwise quit Squad and open it again, and if this keeps happening, reinstall Squad.'
    : browser
      ? 'Reload Squad to save changes. In a browser, pair it with Squad first: the line at the top of the page shows how.'
      : 'This program can’t change Squad. If it is an MCP client, reconnect it in Squad Settings › Access.';
  return Object.assign(new Error(message), { status: 401, code: 'owner_required' });
}

/**
 * A plain browser pairs with a one-time code the person approves in Squad's
 * app, never on a command line (ADR-0305 decision 8). The browser holds a secret
 * pairing id to collect its cookie; the code is only what the person reads
 * and types. Everything is in memory and ends with this bridge launch.
 */
export const OWNER_COOKIE = 'squad_owner';
export function createPairings({ now = () => Date.now(), random = bytes => import('node:crypto').then(crypto => crypto.randomBytes(bytes)) } = {}) {
  const pending = new Map(), sessions = new Set();
  const digest = value => import('node:crypto').then(crypto => crypto.createHash('sha256').update(String(value)).digest('hex'));
  const sweep = () => { for (const [id, row] of pending) if (row.expiresAt <= now()) pending.delete(id); };
  return {
    async start() {
      sweep();
      if (pending.size >= 20) throw Object.assign(new Error('Too many browsers are waiting to pair. Try again in a few minutes.'), { status: 429, code: 'pairing_busy' });
      const id = (await random(32)).toString('hex');
      const code = String((await random(4)).readUInt32BE(0) % 1_000_000).padStart(6, '0');
      pending.set(id, { code, expiresAt: now() + 5 * 60_000, session: '' });
      return { id, code, expiresInSeconds: 300 };
    },
    /** The owner typed this code: the browser showing it is paired. */
    async approve(code) {
      sweep();
      const entry = [...pending.values()].find(row => row.code === String(code || '').replace(/\D/g, '') && !row.session);
      if (!entry) throw Object.assign(new Error('No browser is waiting with that code. Check the code the browser shows, or start again there.'), { status: 404, code: 'pairing_not_found' });
      entry.session = (await random(32)).toString('hex');
      sessions.add(await digest(entry.session));
      return { paired: true };
    },
    /** The browser asks; once approved it receives its cookie, once. */
    collect(id) {
      sweep();
      const entry = pending.get(String(id || ''));
      if (!entry) return { state: 'expired' };
      if (!entry.session) return { state: 'waiting' };
      pending.delete(String(id));
      return { state: 'paired', session: entry.session };
    },
    async verify(cookieHeader) {
      const value = String(cookieHeader || '').split(';').map(part => part.trim()).find(part => part.startsWith(`${OWNER_COOKIE}=`))?.slice(OWNER_COOKIE.length + 1) || '';
      return /^[a-f0-9]{64}$/.test(value) && sessions.has(await digest(value));
    },
    count: () => sessions.size,
    forgetAll: () => sessions.clear(),
  };
}
