// Every check that starts a bridge or an engine goes through here (ADR-0302),
// so no check can reach a real engine, login or provider:
//   1. the environment is built from scratch: temp HOME and engine homes, a
//      PATH of links to a few system tools, no keys but "fixture…" ones;
//   2. AUTOHAND_SQUAD_ENGINE_PATH_ONLY keeps the bridge from searching the
//      usual tool folders, the vendored CLI and the SDK's bundled CLI;
//   3. hermetic-preload.mjs refuses other programs and connections;
//   4. on macOS the kernel sandbox denies the internet and programs outside
//      the fixture folder to the bridge and everything it starts.
// An attempt to run anything else that looks like an engine, or a real engine
// reporting ready, ends the check with GUARD_EXIT before a turn.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { delimiter, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { CHECK_MARKER } from '../../server/check-switches.mjs';

export const GUARD_EXIT = 97;
const root = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const preload = pathToFileURL(join(root, 'scripts/lib/hermetic-preload.mjs')).href;
const ENGINE = /^(codex|claude|autohand|gemini|agy|antigravity|opencode|grok|cursor|copilot|goose|kimi|amp|aider|qwen|droid|pi|npx|uvx|bunx|pnpx)([-._].*)?$/i;
const TOOLS = ['sh', 'bash', 'zsh', 'env', 'git', 'which', 'ps', 'lsof', 'uname', 'sw_vers', 'cat', 'ls', 'sleep', 'kill', 'df', 'id', 'hostname', 'true', 'false', 'echo', 'mkdir', 'rm', 'cp', 'mv', 'grep', 'sed', 'awk', 'tail', 'head', 'sqlite3', 'tar', 'gzip', 'unzip', 'ditto', 'plutil', 'sysctl', 'scutil', 'getconf', 'chmod', 'touch', 'date', 'xcrun', 'python3', 'mkfifo'];
const KEY = /(_API_KEY|_TOKEN|_SECRET|_PASSWORD)$/;
// A check may set anything else, but these only to folders of its own.
const FIXED = new Set(['HOME', 'PATH', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'NODE_OPTIONS', 'AUTOHAND_SQUAD_ENGINE_PATH_ONLY', 'AUTOHAND_HERMETIC_DIR', 'AUTOHAND_HERMETIC_TOOLS', 'AUTOHAND_SQUAD_BACKGROUND_WORK', 'AUTOHAND_SQUAD_CHECK_WORKSPACE_ROOT']);
const real = (path) => { if (!path) return ''; try { return realpathSync(path); } catch { return ''; } };

/** `background` names the work a check is about: observer, scheduler, agenda, mail. Everything else is off. */
export async function hermeticEnv(directory, extra = {}, { background = [] } = {}) {
  const base = realpathSync(directory), bin = join(base, 'hermetic-bin'), home = base; // checks keep their workspaces in the fixture folder, and Squad only takes ones inside HOME
  for (const path of [bin, home, join(home, '.codex'), join(home, '.claude'), join(home, '.config'), join(home, '.local', 'share'), join(home, '.cache'), join(home, '.local', 'state')]) await mkdir(path, { recursive: true });
  writeFileSync(join(base, CHECK_MARKER), JSON.stringify({ directory: base }));
  const inside = (path) => path && (real(path) || '').startsWith(`${base}/`);
  const own = Object.fromEntries(['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME'].filter((key) => inside(extra[key])).map((key) => [key, extra[key]]));
  const fakes = String(extra.PATH || '').split(delimiter).filter(inside);
  await mkdir(join(base, 'squad'), { recursive: true });
  const allowed = new Set([real(process.execPath)]);
  // Vite's esbuild, which a --dev bridge starts: the sandbox below allows it,
  // and the preload refused it, so no dev bridge could start (local-auth lane).
  const esbuild = join(root, 'node_modules', '@esbuild');
  for (const name of existsSync(esbuild) ? readdirSync(esbuild) : []) { const path = real(join(esbuild, name, 'bin', 'esbuild')); if (path) allowed.add(path); }
  // Windows (one packaging check in CI): the scratch environment and the
  // switches only. Links, the preload and the sandbox are Unix; not tested there.
  const windows = process.platform === 'win32', system = process.env.SystemRoot || 'C:\\Windows';
  const link = async (name, target) => { if (windows) return; const path = real(target); if (!path) return; allowed.add(path); await symlink(target, join(bin, name)).catch((error) => { if (error.code !== 'EEXIST') throw error; }); };
  await link('node', process.execPath);
  for (const name of TOOLS) for (const dir of ['/usr/bin', '/bin', '/usr/sbin', '/sbin']) if (existsSync(join(dir, name))) { await link(name, join(dir, name)); break; }
  const kept = Object.fromEntries(Object.entries(extra).filter(([key, value]) => value !== undefined && !FIXED.has(key) && (!KEY.test(key) || /^fixture/i.test(String(value)))));
  return {
    LANG: 'en_US.UTF-8', TERM: 'dumb', TMPDIR: base, USER: 'fixture', LOGNAME: 'fixture', SHELL: '/bin/sh',
    // A check bridge killed mid `git status` must not lock the checkout it runs from.
    GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.test', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.test',
    AUTOHAND_SQUAD_HOME: join(base, 'squad'), AUTOHAND_SQUAD_NATIVE_NOTIFICATIONS: 'macos',
    ...(process.env.CI ? { CI: process.env.CI } : {}),
    ...kept,
    ...(windows ? { SystemRoot: system, TEMP: base, TMP: base, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, ComSpec: join(system, 'System32', 'cmd.exe') } : {}),
    HOME: home, PATH: [...fakes, bin, ...(windows ? [join(system, 'System32')] : [])].join(delimiter), CLAUDE_CONFIG_DIR: join(home, '.claude'), CODEX_HOME: join(home, '.codex'), XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local', 'share'), XDG_CACHE_HOME: join(home, '.cache'), XDG_STATE_HOME: join(home, '.local', 'state'), ...own,
    AUTOHAND_SQUAD_ENGINE_PATH_ONLY: '1', AUTOHAND_SQUAD_CHECK_WORKSPACE_ROOT: root, AUTOHAND_SQUAD_BACKGROUND_WORK: background.length ? `off:${background.join(',')}` : 'off', AUTOHAND_HERMETIC_DIR: base, AUTOHAND_HERMETIC_TOOLS: JSON.stringify([...allowed]),
    NODE_OPTIONS: [...String(extra.NODE_OPTIONS || '').split(/\s+/).filter((part) => part && !part.includes('hermetic-preload')), ...(windows ? [] : [`--import=${preload}`])].join(' '),
  };
}

function sandboxed(directory, env) {
  if (process.platform !== 'darwin' || !existsSync('/usr/bin/sandbox-exec')) return null;
  const base = realpathSync(directory), q = (path) => JSON.stringify(path);
  // Programs: only the fixture folder, the linked tools, what macOS itself
  // ships and the build tools git and Vite start. Everything else is denied.
  const system = ['/bin', '/usr/bin', '/usr/sbin', '/sbin', '/usr/libexec', '/Library/Developer', '/Applications/Xcode.app/Contents/Developer'];
  const build = [real(join(root, 'node_modules', '@esbuild')), real(join(root, 'node_modules', 'esbuild'))].filter(Boolean);
  const allow = [...JSON.parse(env.AUTOHAND_HERMETIC_TOOLS).map((path) => `(literal ${q(path)})`), ...[base, ...system, ...build].map((path) => `(subpath ${q(path)})`)];
  return ['/usr/bin/sandbox-exec', ['-p', `(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))(allow network-outbound (remote unix-socket))(deny process-exec)(allow process-exec ${allow.join('')})(deny process-exec (literal "/usr/bin/security"))`]];
}

export async function readRefusals(directory) {
  const text = await readFile(join(realpathSync(directory), 'hermetic-refused.log'), 'utf8').catch(() => '');
  return text.split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

/**
 * Looks for a way out from inside the sandbox a bridge gets, with curl, which
 * the preload can't reach: loopback must answer and the internet must not.
 */
export async function probeNetwork(directory, env) {
  const box = sandboxed(directory, env);
  if (!box) return { kernel: false, loopback: 'unknown', internet: 'preload only' };
  const server = createServer((request, response) => response.end('ok'));
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const curl = (url) => new Promise((done) => { const child = spawn(box[0], [...box[1], '/usr/bin/curl', '-s', '-o', '/dev/null', '--noproxy', '*', '--max-time', '5', url], { env, stdio: 'ignore' }); child.once('exit', done); child.once('error', () => done(-1)); });
  try {
    const loopback = await curl(`http://127.0.0.1:${server.address().port}/`), outside = await Promise.all([curl('http://1.1.1.1/'), curl('http://example.com/')]);
    return { kernel: true, loopback: loopback === 0 ? 'reached' : `curl ${loopback}`, internet: outside.includes(0) ? 'REACHED' : 'blocked', curlExits: outside };
  } finally { server.close(); }
}

/** Engines that report ready and are not this check's own fakes. */
export function realReadyEngines(rows, directory) {
  const base = real(directory);
  return (rows || []).filter((row) => row?.status === 'ready' && !real(String(row.executable || '').replace(/^~(?=\/)/, base)).startsWith(`${base}/`));
}

// Everything this check started. process.exit skips its `finally`, so a guard
// stop used to leave its browser running.
function descendants() {
  if (process.platform === 'win32') return [];
  const rows = String(spawnSync('/bin/ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' }).stdout || '').trim().split('\n').map((line) => line.trim().split(/\s+/).map(Number));
  const found = [], open = [process.pid];
  while (open.length) { const parent = open.pop(); for (const [pid, ppid] of rows) if (ppid === parent && pid !== process.pid) { found.push(pid); open.push(pid); } }
  return found;
}

function abort(child, message) {
  console.error(`\nHERMETIC GUARD: ${message}\nThe check was stopped.`);
  for (const pid of [...descendants(), child?.pid].filter(Boolean)) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
  process.exit(GUARD_EXIT);
}

const readiness = new WeakMap();
/** Resolves once the bridge's isolation was asserted (observer off, no real engine); a check that sends turns awaits it. */
export function hermeticReady(child) { return readiness.get(child) || Promise.resolve(null); }
const probed = new Map();

/** Starts a bridge (or a daemon, with `command`) hermetically. `env` holds only what the check adds. */
export async function spawnBridge(directory, args, { env = {}, background = [], command = process.execPath, exitOnRefusal = true, probe = /(^|\/)server\.mjs$/.test(String(args[0])), ownerKey = '', ...options } = {}) {
  const base = realpathSync(directory);
  const full = env.AUTOHAND_HERMETIC_DIR === base ? env : await hermeticEnv(directory, env, { background });
  if (!probed.has(base)) probed.set(base, probeNetwork(directory, full));
  const network = await probed.get(base);
  if (network.internet === 'REACHED' || (network.kernel && network.loopback !== 'reached')) abort(null, `the sandbox isn't working: ${JSON.stringify(network)}`);
  const box = sandboxed(directory, full);
  const child = box ? spawn(box[0], [...box[1], command, ...args], { ...options, env: full }) : spawn(command, args, { ...options, env: full });
  if (exitOnRefusal) {
    const log = join(base, 'hermetic-refused.log');
    const look = () => {
      if (!existsSync(log)) return;
      const engines = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((row) => ENGINE.test(row.name) || ENGINE.test(row.path.split('/').pop()));
      if (engines.length) abort(child, `the bridge tried to run ${engines.map((row) => row.path).join(', ')}`);
    };
    const timer = setInterval(look, 50); timer.unref();
    child.once('exit', () => { clearInterval(timer); look(); });
  }
  const port = args[args.indexOf('--port') + 1];
  if (probe && args.includes('--port') && port !== '0') readiness.set(child, assertIsolated(`http://127.0.0.1:${port}`, base, child, { network, background, ownerKey }));
  return child;
}

/** Runs a program of the check's own to its end, hermetically. The program must be in the check's folder. */
export async function runHermetic(directory, command, args, { env = {}, timeout = 30_000, ...options } = {}) {
  const child = await spawnBridge(directory, args, { env, command, probe: false, ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.on('data', (bytes) => { stdout += bytes; }); child.stderr.on('data', (bytes) => { stderr += bytes; });
  const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
  const code = await new Promise((done) => { child.once('exit', done); child.once('error', () => done(-1)); });
  clearTimeout(timer);
  if (code !== 0) throw Object.assign(new Error(`${command} exited ${code}: ${stderr || stdout}`), { code, stdout, stderr });
  return { stdout, stderr };
}

/** For a bridge the check didn't spawn itself (a daemon started it): the same assertions. */
export function assertBridgeIsolated(origin, directory, child, { background = [] } = {}) {
  return probed.get(realpathSync(directory)).then((network) => assertIsolated(origin, realpathSync(directory), child, { network, background }));
}

/** Waits for the bridge, turns the observer off and reads it back, and looks for a real engine. Writes hermetic-evidence.json. */
async function assertIsolated(origin, base, child, { network, background, ownerKey = '' }) {
  // A bridge holding an owner key (ADR-0305) takes this check's writes only with it.
  const call = async (path, generation, init = {}) => (await (await fetch(origin + path, { ...init, headers: { 'content-type': 'application/json', 'x-squad-context': generation, ...(ownerKey ? { 'x-squad-owner': ownerKey } : {}) } })).json());
  while (child.exitCode === null && child.signalCode === null) {
    let context, harnesses, observer;
    try {
      context = (await (await fetch(`${origin}/api/ownership/context`)).json()).data;
      if (context?.state !== 'ready') throw Error('not yet');
      harnesses = await call('/api/harnesses', context.generation);
      if (!harnesses?.success) throw Error('not yet');
      // {settings:{…}} is the form the bridge reads; {enabled:false} is ignored.
      if (!background.includes('observer')) await call('/api/project-observer', context.generation, { method: 'PUT', body: JSON.stringify({ settings: { observeAssignedProjects: false } }) });
      observer = (await call('/api/project-observer', context.generation)).data;
      if (!observer?.settings) throw Error('not yet');
    } catch { await new Promise((done) => { setTimeout(done, 100).unref(); }); continue; }
    const rows = harnesses.data?.harnesses || harnesses.data, found = realReadyEngines(rows, base);
    if (found.length) abort(child, `a real engine reports ready: ${found.map((row) => `${row.id} (${row.executable})`).join(', ')}`);
    if (!background.includes('observer') && (observer.settings.observeAssignedProjects !== false || observer.running)) abort(child, `the project observer is still on: ${JSON.stringify({ observeAssignedProjects: observer.settings.observeAssignedProjects, running: observer.running })}`);
    const evidence = { network, readyRealEngines: found, ready: rows.filter((row) => row.status === 'ready').map((row) => `${row.id} ${row.executable}`), // The setting is as read here; a page that opens the app saves it as on again.
      // What holds is backgroundWork: not started, and a scan refused.
      observer: { settingAtStart: observer.settings.observeAssignedProjects, running: observer.running }, backgroundWork: background.length ? `off:${background.join(',')}` : 'off', background, waitScale: process.env.CI ? 'ci' : Number(process.env.AUTOHAND_CHECK_WAIT_SCALE) || 1 };
    writeFileSync(join(base, 'hermetic-evidence.json'), JSON.stringify(evidence));
    if (process.env.AUTOHAND_HERMETIC_EVIDENCE) console.error(`HERMETIC EVIDENCE ${JSON.stringify(evidence)}`);
    return evidence;
  }
  return null;
}

/** A stand-in Autohand CLI: installed and signed in, but any turn fails. Its calls are in `${path}.calls`. */
export async function fakeAutohand(directory) {
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).autohand.cliVersion;
  const path = join(realpathSync(directory), 'fixture-autohand');
  await writeFile(path, `#!${process.execPath}
const args = process.argv.slice(2);
require('node:fs').appendFileSync(${JSON.stringify(`${path}.calls`)}, JSON.stringify(args) + '\\n');
if (args.includes('--version') || args.includes('-v')) { console.log(${JSON.stringify(version)}); process.exit(0); }
if (args.includes('--help')) { console.log('autohand fixture'); process.exit(0); }
console.error('HERMETIC: the fixture Autohand CLI was asked to run a turn'); process.exit(64);
`);
  await chmod(path, 0o755);
  return path;
}
