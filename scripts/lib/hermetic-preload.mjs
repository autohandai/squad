// Loaded into every bridge a check starts (NODE_OPTIONS). Refuses to run any
// program outside the fixture folder and the allowed tools, and any
// connection off this machine, before either happens. Engine attempts are
// recorded for lib/hermetic.mjs, which fails the check.
import childProcess from 'node:child_process';
import { appendFileSync, realpathSync, statSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { basename, delimiter, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const directory = process.env.AUTOHAND_HERMETIC_DIR;
const tools = new Set(JSON.parse(process.env.AUTOHAND_HERMETIC_TOOLS || '[]'));
const log = join(directory, 'hermetic-refused.log');
const real = (path) => { if (!path) return ''; try { return realpathSync(path); } catch { return ''; } };
const home = real(directory);
function locate(command, options) {
  const text = String(command);
  if (text.includes('/') || isAbsolute(text)) return real(resolve(options?.cwd ? String(options.cwd) : process.cwd(), text));
  for (const dir of String((options?.env || process.env).PATH || '').split(delimiter)) { const path = dir && real(join(dir, text)); if (path) return path; }
  return '';
}
const SYSTEM = ['/bin/', '/usr/bin/', '/usr/sbin/', '/sbin/', '/usr/libexec/'];
const ENGINE_NAME = /^(codex|claude|autohand|gemini|agy|antigravity|opencode|grok|cursor|copilot|goose|kimi|amp|aider|qwen|droid|pi|npx|uvx|bunx|pnpx)([-._].*)?$/i;
const allowed = (path) => path.startsWith(`${home}/`) || tools.has(path);
const program = (path) => { try { const info = statSync(path); return info.isFile() && Boolean(info.mode & 0o111); } catch { return false; } };
function refused(name, path) {
  appendFileSync(log, `${JSON.stringify({ name: basename(String(name)), path, pid: process.pid })}\n`);
  return Object.assign(new Error(`Hermetic check: refused to run ${basename(String(name))} (${path})`), { code: 'EHERMETIC', errno: -1, path: String(name) });
}
// What a shell would run can't be known without running it, so this reads the
// words: a path to a program outside the check, or an engine's name on PATH.
// A name built from variables gets past it; on macOS the kernel sandbox stops
// that too, on Linux PATH holds no engine.
function shellRefusal(text, options) {
  const words = [...String(text).matchAll(/'([^']*)'|"([^"]*)"|([^\s;|&()<>`'"]+)/g)].map((match) => match[1] ?? match[2] ?? match[3]).flatMap((word) => [word, ...word.split(/[\s;|&()<>`'"=]+/)]).filter(Boolean);
  for (const word of words) {
    if (!word.includes('/') && !ENGINE_NAME.test(word)) continue;
    const path = locate(word, options);
    if (!path || allowed(path) || !program(path)) continue;
    if (SYSTEM.some((folder) => path.startsWith(folder)) && !ENGINE_NAME.test(basename(path))) continue;
    return refused(word, path);
  }
  return null;
}
function refusal(command, options, args = []) {
  if (options?.shell) return shellRefusal([command, ...args].join(' '), options);
  const path = locate(command, options);
  // Not found: let the real call report ENOENT as it always has.
  if (!path) return null;
  if (!allowed(path)) return refused(command, path);
  if (/^(sh|bash|zsh|dash|env)$/.test(basename(String(command)))) return shellRefusal(args.join(' '), options);
  return null;
}
const optionsOf = (args) => args.find((arg) => arg && typeof arg === 'object' && !Array.isArray(arg));
const listOf = (args) => (Array.isArray(args[0]) ? args[0] : []);
// A child that failed to start, as for ENOENT, reporting the refusal.
function failedChild(failure) {
  const child = originals.spawn(join(home, 'hermetic-refused-program'), [], { stdio: 'ignore' });
  const emit = child.emit.bind(child);
  child.emit = (event, ...values) => emit(event, ...(event === 'error' ? [failure] : values));
  return child;
}
const originals = Object.fromEntries(['spawn', 'fork', 'execFile', 'exec', 'spawnSync', 'execFileSync', 'execSync'].map((name) => [name, childProcess[name]]));
const refusalFor = {
  spawn: (command, rest) => refusal(command, optionsOf(rest), listOf(rest)),
  execFile: (command, rest) => refusal(command, optionsOf(rest), listOf(rest)),
  fork: (module, rest) => refusal(optionsOf(rest)?.execPath || process.execPath, optionsOf(rest)),
  exec: (command, rest) => shellRefusal(command, optionsOf(rest)),
  spawnSync: (command, rest) => refusal(command, optionsOf(rest), listOf(rest)),
  execFileSync: (command, rest) => refusal(command, optionsOf(rest), listOf(rest)),
  execSync: (command, rest) => shellRefusal(command, optionsOf(rest)),
};
for (const name of ['spawn', 'fork', 'execFile', 'exec']) {
  childProcess[name] = function (command, ...rest) {
    const failure = refusalFor[name](command, rest);
    if (!failure) return originals[name].call(this, command, ...rest);
    const callback = rest.at(-1), child = failedChild(failure);
    if ((name === 'execFile' || name === 'exec') && typeof callback === 'function') { child.on('error', () => {}); process.nextTick(callback, failure, '', ''); }
    return child;
  };
}
// promisify(execFile) and promisify(exec) resolve to { stdout, stderr } and
// carry `.child` through Node's own promisify.custom, so the wrapper has one
// that refuses first and then delegates to the original's.
for (const name of ['execFile', 'exec']) {
  const original = originals[name][promisify.custom];
  Object.defineProperty(childProcess[name], promisify.custom, { configurable: true, enumerable: false, value: (command, ...rest) => {
    const failure = refusalFor[name](command, rest);
    if (!failure) return original(command, ...rest);
    const child = failedChild(failure); child.on('error', () => {});
    return Object.assign(Promise.reject(Object.assign(failure, { stdout: '', stderr: '' })), { child });
  } });
}
for (const name of ['spawnSync', 'execFileSync', 'execSync']) {
  childProcess[name] = function (command, ...rest) {
    const failure = refusalFor[name](command, rest);
    if (!failure) return originals[name].call(this, command, ...rest);
    if (name === 'spawnSync') return { error: failure, status: null, signal: null, stdout: '', stderr: '', output: [null, '', ''], pid: 0 };
    throw failure;
  };
}
syncBuiltinESMExports();

const connect = net.Socket.prototype.connect;
const LOOPBACK = /^(localhost|127\.|::1$|::ffff:127\.|0\.0\.0\.0$)/;
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const options = typeof first === 'object' && first ? first : { port: first, host: typeof args[1] === 'string' ? args[1] : undefined };
  const host = options.path ? '' : String(options.host || 'localhost');
  if (!host || LOOPBACK.test(host)) return connect.apply(this, args);
  process.nextTick(() => this.destroy(Object.assign(new Error(`Hermetic check: no connection to ${host}`), { code: 'EHERMETIC' })));
  return this;
};
