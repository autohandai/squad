// Autohand Voice on this computer (ADR-0260): dictation recorded and
// transcribed on-device by the bundled `squad-voice` helper (Parakeet TDT v3
// via FluidAudio on the Neural Engine). The bridge runs one recording at a
// time; the browser asks it to start and stop, so the same mic button works in
// the desktop window, Quick Chat and a browser on this Mac.
import { spawn } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const HELPER = 'squad-voice';

/** The packaged runtime ships it under vendor/; a checkout builds it in native/. */
export function helperCandidates(rootDir, env = process.env) {
  return [
    env.AUTOHAND_SQUAD_VOICE_HELPER,
    join(rootDir, 'vendor', HELPER, HELPER),
    join(rootDir, 'native', 'voice-helper', '.build', 'release', HELPER),
  ].filter(Boolean);
}

export function createVoiceService({ rootDir, env = process.env, platform = process.platform, recordingLeaseMs = 30_000, spawnImpl = spawn, accessImpl = access } = {}) {
  let helper; // resolved path, or null when there is none
  let preparing = null; // { fraction, error, done }
  let session = null; // At most one helper owns the microphone.
  let locating;

  async function locate() {
    locating ||= (async () => {
      if (platform !== 'darwin') return null;
      for (const candidate of helperCandidates(rootDir, env)) {
        try { await accessImpl(candidate, constants.X_OK); return candidate; } catch { /* next */ }
      }
      return null;
    })();
    helper = await locating;
    return helper;
  }

  /** Run a helper command and collect its JSON lines. */
  function run(args, { onLine } = {}) {
    const child = spawnImpl(helper, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const lines = [];
    // The helper can exit between an access check and the next command.
    child.stdin.on('error', () => {});
    child.stderr.resume();
    const reader = createInterface({ input: child.stdout });
    reader.on('line', line => {
      let event; try { event = JSON.parse(line); } catch { return; }
      if (!event || typeof event !== 'object') return;
      if (event.event !== 'level') lines.push(event);
      onLine?.(event);
    });
    const done = new Promise(resolve => child.once('close', code => resolve({ code, lines })));
    child.once('error', () => {});
    return { child, lines, done };
  }
  const errorOf = (lines, fallback) => {
    const failure = lines.find(line => line.event === 'error');
    return Object.assign(new Error(failure?.message || fallback), { status: failure?.code === 'microphone_denied' ? 403 : 503, code: failure?.code || 'voice_failed' });
  };

  async function status() {
    if (!await locate()) return { available: false, reason: platform === 'darwin' ? 'This Squad build has no on-device voice.' : 'On-device voice is available on macOS.' };
    const { lines } = await run(['status']).done;
    const report = lines.find(line => 'modelReady' in line) || {};
    if (!('modelReady' in report)) throw errorOf(lines, 'Could not check the dictation model.');
    return { available: true, engine: 'parakeet-tdt-0.6b-v3', modelReady: Boolean(report.modelReady), listening: Boolean(session),
      preparing: preparing && !preparing.done ? { fraction: preparing.fraction } : null, prepareError: preparing?.error || '' };
  }

  async function prepare() {
    if (!await locate()) throw Object.assign(new Error('This Squad build has no on-device voice.'), { status: 404 });
    if (preparing && !preparing.done) return status();
    preparing = { fraction: 0, error: '', done: false };
    const job = run(['prepare'], { onLine: line => { if (line.event === 'progress' && Number.isFinite(line.fraction)) preparing.fraction = Math.max(0, Math.min(1, line.fraction)); } });
    void job.done.then(({ code, lines }) => { preparing.done = true; if (code !== 0) preparing.error = errorOf(lines, 'The model could not be downloaded.').message; });
    return status();
  }

  async function start(owner = '') {
    if (!await locate()) throw Object.assign(new Error('This Squad build has no on-device voice.'), { status: 404 });
    if (session) throw Object.assign(new Error('Dictation is already listening.'), { status: 409 });
    const levels = [];
    let sequence = 0;
    let signal;
    const started = new Promise(resolve => { signal = resolve; });
    const job = run(['listen'], { onLine(line) {
      if (line.event === 'listening' || line.event === 'error') signal();
      if (line.event !== 'level' || !Number.isFinite(line.value)) return;
      sequence++;
      levels.push(Math.max(0, Math.min(1, line.value)));
      if (levels.length > 100) levels.shift();
    } });
    session = { ...job, owner, meter: () => ({ levels, sequence }) };
    const current = session;
    const timer = setTimeout(signal, 30_000);
    job.done.then(() => {
      clearTimeout(current.lease);
      if (session === current) session = null;
    });
    try { await Promise.race([started, job.done]); } finally { clearTimeout(timer); }
    if (session !== current || !job.lines.some(line => line.event === 'listening')) {
      if (session === current) { session = null; job.child.kill('SIGKILL'); }
      throw errorOf(job.lines, 'Dictation could not start.');
    }
    // The meter doubles as a heartbeat. A window can disappear without
    // delivering pagehide. Legacy clients have no recording key or meter.
    if (owner) {
      current.lease = setTimeout(() => {
        if (session === current) void finish('cancel', owner);
      }, recordingLeaseMs);
      current.lease.unref();
    }
    return { listening: true };
  }

  function ownedSession(owner = '') {
    if (!session || owner !== session.owner) throw Object.assign(new Error('Dictation is not listening.'), { status: 409 });
    return session;
  }

  async function finish(command, owner) {
    const job = ownedSession(owner);
    clearTimeout(job.lease);
    session = null;
    job.child.stdin.end(`${command}\n`);
    const timer = setTimeout(() => job.child.kill('SIGKILL'), 120_000);
    const { lines } = await job.done.finally(() => clearTimeout(timer));
    if (command === 'cancel') return { cancelled: true };
    const text = lines.find(line => line.event === 'text');
    if (!text) throw errorOf(lines, 'Transcription did not finish.');
    return { text: String(text.text || '') };
  }

  function levels(owner) {
    const job = ownedSession(owner);
    job.lease?.refresh();
    return job.meter();
  }

  return {
    status, prepare, start, levels,
    stop: owner => finish('stop', owner),
    cancel: owner => finish('cancel', owner),
    close() { if (session) void finish('cancel', session.owner); },
  };
}
