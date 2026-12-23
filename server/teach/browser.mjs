// The browser window a task is taught in (ADR-0351): the person's own Chrome,
// Edge or Brave, with an empty profile that is deleted afterwards. Squad talks
// to it over a private pipe, so no port is open for anything else to use, and
// the browser closes itself if Squad goes away.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import { delimiter, join } from 'node:path';

const PREFIX = 'squad-teach-';
const MAC = [['Google Chrome', 'Google Chrome'], ['Microsoft Edge', 'Microsoft Edge'], ['Brave Browser', 'Brave'], ['Chromium', 'Chromium']];
const WINDOWS = [['Google/Chrome/Application/chrome.exe', 'Google Chrome'], ['Microsoft/Edge/Application/msedge.exe', 'Microsoft Edge'], ['BraveSoftware/Brave-Browser/Application/brave.exe', 'Brave']];
const LINUX = [['google-chrome', 'Google Chrome'], ['google-chrome-stable', 'Google Chrome'], ['microsoft-edge', 'Microsoft Edge'], ['brave-browser', 'Brave'], ['chromium', 'Chromium'], ['chromium-browser', 'Chromium']];

/** A Snap browser keeps its files in a /tmp of its own, which Squad can't clear. */
const fromSnap = path => { try { return path.includes('/snap/') || (statSync(path).size < 65536 && readFileSync(path, 'utf8').includes('/snap/')); } catch { return false; } };

/** `{ path, name }` of a browser that can be taught in, or null. */
export function findBrowser({ env = process.env, platform = process.platform, home = os.homedir(), exists = existsSync } = {}) {
  const chosen = env.AUTOHAND_SQUAD_TEACH_BROWSER;
  if (chosen) return exists(chosen) ? { path: chosen, name: 'browser' } : null;
  const places = platform === 'darwin'
    ? MAC.flatMap(([app, name]) => ['/Applications', join(home, 'Applications')].map(folder => [join(folder, `${app}.app`, 'Contents', 'MacOS', app), name]))
    : platform === 'win32'
      ? WINDOWS.flatMap(([path, name]) => [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean).map(folder => [join(folder, path), name]))
      : LINUX.flatMap(([file, name]) => String(env.PATH || '').split(delimiter).filter(Boolean).map(folder => [join(folder, file), name]));
  const found = places.find(([path]) => exists(path) && !(platform === 'linux' && fromSnap(path)));
  return found ? { path: found[0], name: found[1] } : null;
}

/** Only what a browser needs from Squad's environment: no keys, no tokens. */
const browserEnv = env => Object.fromEntries(Object.entries(env).filter(([key]) => /^(PATH|HOME|USER|LOGNAME|LANG|LC_\w+|TMPDIR|TEMP|TMP|DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|XDG_\w+|DBUS_SESSION_BUS_ADDRESS|SYSTEMROOT|WINDIR|LOCALAPPDATA|APPDATA|USERPROFILE|PROGRAMFILES(\(X86\))?|PROGRAMDATA|SYSTEMDRIVE|COMSPEC)$/i.test(key)));

const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
/** Profiles left by a Squad that was killed. One that is running keeps its own. */
export async function clearLeftProfiles(folder = os.tmpdir()) {
  for (const name of await readdir(folder).catch(() => [])) {
    const pid = Number(new RegExp(`^${PREFIX}(\\d+)-`).exec(name)?.[1]);
    if (pid && pid !== process.pid && !alive(pid)) await rm(join(folder, name), { recursive: true, force: true }).catch(() => {});
  }
}

export async function openBrowser({ path, headless = false, env = process.env, onEvent, onExit }) {
  const profile = await mkdtemp(join(os.tmpdir(), `${PREFIX}${process.pid}-`));
  const args = ['--remote-debugging-pipe', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-background-networking', '--disable-component-update', '--disable-features=PasswordManagerOnboarding', '--window-size=1200,860',
    // The profile is thrown away: it never needs the person's keychain.
    ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : process.platform === 'linux' ? ['--password-store=basic'] : []),
    ...(headless ? ['--headless=new'] : []), 'about:blank'];
  const child = spawn(path, args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], env: browserEnv(env) });
  const waiting = new Map();
  let id = 0, rest = '', gone = false, end;
  const ended = new Promise(done => { end = done; });
  const finish = async () => {
    if (gone) return;
    gone = true;
    for (const { reject } of waiting.values()) reject(new Error('The browser window closed.'));
    waiting.clear();
    // A browser can still be writing its last files.
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
    end(); onExit?.();
  };
  child.once('error', finish); child.once('exit', finish);
  child.stdio[3].on('error', () => {}); child.stdio[4].on('error', () => {});
  child.stdio[4].setEncoding('utf8');
  child.stdio[4].on('data', chunk => {
    rest += chunk;
    for (let cut = rest.indexOf('\0'); cut >= 0; cut = rest.indexOf('\0')) {
      let message; try { message = JSON.parse(rest.slice(0, cut)); } catch { message = {}; }
      rest = rest.slice(cut + 1);
      if (message.id) { const waiter = waiting.get(message.id); waiting.delete(message.id); if (message.error) waiter?.reject(new Error(message.error.message)); else waiter?.resolve(message.result); }
      else if (message.method) onEvent(message.method, message.params || {}, message.sessionId || '');
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (gone) { reject(new Error('The browser window closed.')); return; }
    waiting.set(id += 1, { resolve, reject });
    child.stdio[3].write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
  });
  async function close() {
    if (gone) { await ended; return; }
    void send('Browser.close').catch(() => {});
    const timer = setTimeout(() => child.kill('SIGKILL'), 4000);
    await ended; clearTimeout(timer);
  }
  return { send, close, profile, pid: child.pid, kill: () => { if (!gone) child.kill('SIGKILL'); } };
}
