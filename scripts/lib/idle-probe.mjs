// Preloaded into a bridge by scripts/check-idle.mjs (NODE_OPTIONS=--import).
// It counts what wakes the event loop while nothing is happening: every timer
// callback that fires, grouped by the place that scheduled it, and every HTTP
// request, grouped by method and path. It also reads the event loop's
// utilisation and the heap. A counter snapshot is written to
// AUTOHAND_IDLE_PROBE_OUT on SIGUSR2 (and every few seconds while idle), so the
// check can take a window by subtracting two snapshots.
//
// Test-only: production never loads this file.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { Session } from 'node:inspector';
import { performance } from 'node:perf_hooks';
import diagnostics from 'node:diagnostics_channel';
import { fileURLToPath } from 'node:url';

const out = process.env.AUTOHAND_IDLE_PROBE_OUT;
const root = fileURLToPath(new URL('../..', import.meta.url));
const self = fileURLToPath(import.meta.url);
const timers = new Map();
const requests = new Map();
const bump = (map, key) => map.set(key, (map.get(key) || 0) + 1);

function site() {
  const stack = new Error().stack.split('\n').slice(3);
  for (const line of stack) {
    if (line.includes(self) || line.includes('node:internal')) continue;
    const match = /\(?((?:file:\/\/)?\/[^():]+):(\d+):\d+\)?$/.exec(line.trim());
    if (!match) continue;
    const file = match[1].replace('file://', '');
    if (file.includes('/node_modules/')) return `${file.slice(file.lastIndexOf('/node_modules/') + 14)}:${match[2]}`;
    return `${file.startsWith(root) ? file.slice(root.length) : file}:${match[2]}`;
  }
  // Scheduled by Node itself (an HTTP socket's keep-alive or header timeout):
  // name the innermost Node frame.
  const internal = stack.find((line) => line.includes('node:') && !line.includes(self));
  return internal ? internal.trim().replace(/^at /, '').replace(/\s*\(?node:internal\//, ' node:').replace(/:\d+\)?$/, '') : 'unknown';
}

const original = { setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval, setImmediate: globalThis.setImmediate };
for (const name of ['setTimeout', 'setInterval']) {
  const schedule = original[name];
  globalThis[name] = function probed(callback, ...rest) {
    if (typeof callback !== 'function') return schedule.call(this, callback, ...rest);
    const where = `${name === 'setInterval' ? 'interval' : 'timeout'} ${site()}`;
    return schedule.call(this, function counted(...args) { bump(timers, where); return callback.apply(this, args); }, ...rest);
  };
}

diagnostics.subscribe('http.server.request.start', ({ request }) => {
  const path = String(request.url || '').split('?')[0].replace(/\/[0-9a-f-]{16,}|\/(asq|group|run|req)[-_][^/]+/gi, '/:id');
  bump(requests, `${request.method} ${path}`);
});

function snapshot() {
  const now = performance.eventLoopUtilization();
  const usage = process.resourceUsage();
  const memory = process.memoryUsage();
  return {
    at: Date.now(), pid: process.pid, role: process.argv.slice(1).map((arg) => arg.replace(root, '')).join(' '),
    eventLoop: { idle: now.idle, active: now.active, utilization: now.utilization },
    cpuMicros: usage.userCPUTime + usage.systemCPUTime,
    memory: { rss: memory.rss, heapUsed: memory.heapUsed, heapTotal: memory.heapTotal, external: memory.external, arrayBuffers: memory.arrayBuffers },
    handles: process.getActiveResourcesInfo().reduce((all, kind) => { all[kind] = (all[kind] || 0) + 1; return all; }, {}),
    timers: Object.fromEntries(timers), requests: Object.fromEntries(requests),
  };
}
// One file per process: the bridge is a broker that forks the private runtime,
// and both (and any node child) carry the probe.
// A new token in `${out}.gc` asks for a full collection before the next
// snapshot (with --expose-gc), so heap numbers compare live data, not garbage.
let collected = '';
function write() {
  if (!out) return;
  if (typeof globalThis.gc === 'function' && existsSync(`${out}.gc`)) {
    const token = readFileSync(`${out}.gc`, 'utf8');
    if (token !== collected) { collected = token; globalThis.gc(); }
  }
  const file = `${out}-${process.pid}.json`;
  writeFileSync(file + '.tmp', JSON.stringify(snapshot()));
  renameSync(file + '.tmp', file);
}
process.on('SIGUSR2', write);
// `${out}.profile` holding a number of milliseconds asks every probed process
// for a CPU profile of that long, written to `${out}-<pid>.cpuprofile`.
let profiled = false;
function maybeProfile() {
  if (!out || profiled || !existsSync(`${out}.profile`)) return;
  profiled = true;
  const duration = Number(readFileSync(`${out}.profile`, 'utf8')) || 30_000;
  const session = new Session(); session.connect();
  session.post('Profiler.enable', () => session.post('Profiler.setSamplingInterval', { interval: 500 }, () => session.post('Profiler.start', () => {
    original.setTimeout(() => session.post('Profiler.stop', (error, result) => {
      if (!error) writeFileSync(`${out}-${process.pid}.cpuprofile`, JSON.stringify(result.profile));
      session.disconnect();
    }), duration).unref();
  })));
}
// The probe's own writer is unref'd and uncounted (it uses the original timer).
original.setInterval(() => { write(); maybeProfile(); }, 5000).unref();
