// More than one sign-in per engine (ADR-0348). Claude Code and Codex each keep
// everything about an account in one folder and read an environment variable
// that moves it, so an extra account is an extra private folder. Squad runs
// the vendor's own sign-in there and never reads what it stores. The person's
// own sign-in (~/.claude, ~/.codex) is the default account and is not touched.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { writePersistentJson } from '../persistent-json.mjs';
import { ACCOUNT_ENGINES, normalizeAccountId } from '../../src/lib/harness.js';
import { parseAccountStatus as claudeStatus } from './claude.mjs';
import { parseAccountStatus as codexStatus } from './codex.mjs';
import { guiSafeEnv } from './discovery.mjs';

export { ACCOUNT_ENGINES, normalizeAccountId };
export const MAX_ACCOUNTS_PER_ENGINE = 10;

// The folder variable, and every credential variable the CLI would prefer over
// the account's own sign-in. `undefined` removes a variable from the child.
const ENGINE_ENV = Object.freeze({
  claude: { home: 'CLAUDE_CONFIG_DIR', drop: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'] },
  codex: { home: 'CODEX_HOME', drop: ['OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN'] },
});

const STATUS = Object.freeze({
  claude: { args: ['auth', 'status'], parse: claudeStatus, logout: ['auth', 'logout'] },
  codex: { args: ['login', 'status'], parse: codexStatus, logout: ['logout'] },
});
const STATUS_TTL_MS = 5 * 60_000;

// Never the synchronous probe detection uses: ten accounts would hold up every
// chat on the bridge while their CLIs start.
function ask(executable, args, env, timeout = 12_000) {
  return new Promise((resolve) => {
    execFile(executable, args, { env: guiSafeEnv(env), timeout, windowsHide: true, maxBuffer: 1024 * 1024, shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(executable) },
      (error, stdout, stderr) => resolve({ ok: !error, stdout: String(stdout || ''), stderr: String(stderr || '') }));
  });
}

export function accountEnv(engine, home) {
  const rule = ENGINE_ENV[engine];
  if (!rule || !home) return {};
  return { ...Object.fromEntries(rule.drop.map((name) => [name, undefined])), [rule.home]: home };
}

function accountName(value) {
  const name = String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!name) throw Object.assign(new Error('Give the account a name, such as Work.'), { status: 400 });
  return name;
}

export function createEngineAccounts({ stateDir }) {
  const file = join(stateDir, 'engine-accounts.json');
  const root = join(stateDir, 'engine-accounts');
  let accounts = [];
  let unreadable = false;
  if (existsSync(file)) {
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      if (!Array.isArray(saved?.accounts)) throw new Error('no accounts');
      accounts = saved.accounts.filter((item) => ACCOUNT_ENGINES.includes(item?.engine) && normalizeAccountId(item.id) === item.id && item.id);
    } catch { unreadable = true; }
  }
  let writes = Promise.resolve();
  const change = (next) => {
    const work = writes.catch(() => {}).then(async () => {
      if (unreadable) throw new Error('Saved engine accounts could not be read. Keep the file and repair it before changing accounts.');
      const updated = next(accounts);
      await writePersistentJson(file, { version: 1, accounts: updated });
      accounts = updated;
    });
    writes = work;
    return work;
  };
  const home = (account) => join(root, account.engine, account.id);
  const find = (engine, id) => accounts.find((item) => item.engine === engine && item.id === id) || null;
  const known = (engine, id) => {
    const account = find(engine, id);
    if (!account) throw Object.assign(new Error('That account is not on this computer.'), { status: 404 });
    return account;
  };
  const statuses = new Map();
  const context = (engine, id) => {
    const accountId = ACCOUNT_ENGINES.includes(engine) ? normalizeAccountId(id) : '';
    if (!accountId) return { account: '', env: {} };
    const account = find(engine, accountId);
    if (!account) return { account: accountId, missing: true, env: {} };
    const folder = home(account);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') chmodSync(folder, 0o700);
    return { account: accountId, name: account.name, env: accountEnv(engine, folder) };
  };
  return {
    list: (engine) => accounts.filter((item) => !engine || item.engine === engine).map((item) => ({ ...item })),
    name: (engine, id) => find(engine, id)?.name || '',
    /** What detection and a turn need. `missing` must stop the turn: the default sign-in may be somebody else's bill. */
    context,
    /** Each account's sign-in, as rows for the engine list. */
    async statuses(engine, executable, { refresh = false } = {}) {
      return Promise.all(accounts.filter((item) => item.engine === engine).map(async (account) => {
        const cached = statuses.get(account.id);
        if (!refresh && cached && cached.executable === executable && Date.now() - cached.at < STATUS_TTL_MS) return { ...cached.row, accountName: account.name };
        const base = { accountId: account.id, accountName: account.name };
        if (!executable) return { ...base, status: 'not-detected', account: null };
        const result = await ask(executable, STATUS[engine].args, context(engine, account.id).env);
        const found = STATUS[engine].parse(result);
        const row = { ...base, status: found?.signedIn ? 'ready' : 'setup-required', account: found?.signedIn ? found : null,
          detail: found?.signedIn ? '' : `${account.name} is not signed in.` };
        statuses.set(account.id, { at: Date.now(), executable, row });
        return row;
      }));
    },
    async add({ engine, name }) {
      if (!ACCOUNT_ENGINES.includes(engine)) throw Object.assign(new Error('Only Claude Code and Codex can have more than one account.'), { status: 400 });
      const account = { id: randomBytes(8).toString('hex'), engine, name: accountName(name), createdAt: new Date().toISOString() };
      await change((current) => {
        const same = current.filter((item) => item.engine === engine);
        if (same.length >= MAX_ACCOUNTS_PER_ENGINE) throw Object.assign(new Error(`An engine can have up to ${MAX_ACCOUNTS_PER_ENGINE} extra accounts.`), { status: 400 });
        if (same.some((item) => item.name.toLowerCase() === account.name.toLowerCase())) throw Object.assign(new Error('Another account already has that name.'), { status: 409 });
        return [...current, account];
      });
      return { ...account };
    },
    async rename(engine, id, value) {
      const name = accountName(value);
      known(engine, id);
      await change((current) => {
        if (current.some((item) => item.engine === engine && item.id !== id && item.name.toLowerCase() === name.toLowerCase())) throw Object.assign(new Error('Another account already has that name.'), { status: 409 });
        return current.map((item) => (item.engine === engine && item.id === id ? { ...item, name } : item));
      });
      return { ...known(engine, id) };
    },
    /** Forget the account first, so no new turn can start in a folder that is going away. */
    async remove(engine, id, { executable = '' } = {}) {
      const folder = home(known(engine, id));
      const { env } = context(engine, id);
      await change((current) => current.filter((item) => !(item.engine === engine && item.id === id)));
      statuses.delete(id);
      // Claude Code keeps a Mac sign-in in the keychain, not in the folder.
      if (executable) await ask(executable, STATUS[engine].logout, env, 15_000);
      await rm(folder, { recursive: true, force: true });
    },
  };
}
