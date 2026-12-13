#!/usr/bin/env node
// Squad at rest (ADR-0322): a bridge with 30 members and four group chats with
// history, opened in a browser the way the desktop webview opens it, and then
// left alone. Measures, over an idle window after a warm-up:
//   - CPU of the bridge process tree and of the browser process tree, from
//     `ps` cumulative CPU time (so short bursts between samples still count);
//   - the bridge's event-loop utilisation, RSS and heap at the start and end;
//   - every timer callback the bridge ran, grouped by where it was scheduled,
//     and every HTTP request it served, grouped by path (scripts/lib/idle-probe.mjs);
// and fails when any of them is over budget.
//
// Usage:
//   node scripts/check-idle.mjs                       # the budget check (~2.5 min)
//   node scripts/check-idle.mjs --minutes=10 --json=/tmp/idle.json   # a measurement
//   node scripts/check-idle.mjs --no-browser          # the bridge on its own
//   node scripts/check-idle.mjs --report-only         # print, never fail
//
// Everything runs in a throwaway state dir on free ports; the installed app,
// its state dir (~/.autohand/squad) and its ports are never touched.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { delay, startBridge, startBrowser, until } from './lib/reliability-browser.mjs';
import { seedOwnedCanonicalFixture } from './lib/owned-bridge-fixture.mjs';
import { memberFixture } from './lib/member-fixture.mjs';

const args = Object.fromEntries(process.argv.slice(2).map((arg) => { const [key, value] = arg.replace(/^--/, '').split('='); return [key, value ?? true]; }));
const minutes = Number(args.minutes || 1.5);
const warmupSeconds = Number(args.warmup || 45);
const withBrowser = !args['no-browser'];
const reportOnly = Boolean(args['report-only']);

// Budgets. Idle means nobody is typing, no member is working and no phone is
// connected. The numbers behind them are in ADR-0322 (five-minute windows on
// an M-series Mac, before -> after): bridge timers 262 -> 48 a minute, app
// requests 265 -> 52 a minute, page style recalcs 104 -> 17 a minute, page
// main-thread time 6.7% -> 1.6%, bridge CPU 0.9% -> 0.5%, browser CPU 13.5% ->
// 4.9%.
//
// The counters are the guard: they do not depend on how fast or how busy the
// machine is, and each sits between the two measurements with room for a
// 90-second window catching one more 30-second poll than the next (a new
// one-second poll adds 60 a minute and fails). The CPU and time budgets are
// backstops, loose on purpose: process CPU moves with machine load. The
// browser backstop is the page's own renderer process (9.7-10.3% before,
// 3.0-4.3% after); the whole browser tree is reported and not budgeted,
// because headless Chrome's own browser process read 0.5% and 3.9% on the
// same build minutes apart.
const BUDGET = {
  bridgeCpuPercent: Number(process.env.AUTOHAND_IDLE_BRIDGE_CPU ?? 2.0),
  bridgeTimersPerMinute: Number(process.env.AUTOHAND_IDLE_TIMERS ?? 70),
  bridgeRequestsPerMinute: Number(process.env.AUTOHAND_IDLE_REQUESTS ?? 75),
  pageStyleRecalcsPerMinute: Number(process.env.AUTOHAND_IDLE_STYLE_RECALCS ?? 45),
  pageTaskPercent: Number(process.env.AUTOHAND_IDLE_PAGE_TASK ?? 4.0),
  pageCpuPercent: Number(process.env.AUTOHAND_IDLE_PAGE_CPU ?? 7.5),
  heapGrowthMB: Number(process.env.AUTOHAND_IDLE_HEAP_GROWTH_MB ?? 8),
};

const MEMBER_COUNT = 30;
const GROUPS = [['Release review', 8], ['Launch week', 12], ['Support rota', 6], ['Design crit', 30]];
const HISTORY_PER_GROUP = 120;

function processTable() {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,time=,rss=,command='], { encoding: 'utf8', maxBuffer: 64 << 20 }).trim().split('\n');
  return rows.map((line) => {
    const [, pid, ppid, time, rss, command] = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+(.*)$/.exec(line) || [];
    if (!pid) return null;
    const parts = time.split(/[:-]/).map(Number);
    const seconds = parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts.length === 2 ? parts[0] * 60 + parts[1] : parts[0];
    return { pid: Number(pid), ppid: Number(ppid), cpu: seconds, rss: Number(rss) * 1024, command };
  }).filter(Boolean);
}
// Linux ps prints whole seconds. At 90 seconds, one tick in that display is
// already more than one percentage point. Read the kernel clock ticks for
// the processes in the two measured trees.
const ticksPerSecond = process.platform === 'linux' ? Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' })) : null;
function measuredRow(row) {
  if (ticksPerSecond === null) return row;
  let stat;
  try { stat = readFileSync(`/proc/${row.pid}/stat`, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT' || error.code === 'ESRCH') return null; throw error; }
  // Fields 14 and 15 are user and system CPU ticks. Field 2 is a name
  // in parentheses which can itself contain spaces and closing parentheses.
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  const cpu = (Number(fields[11]) + Number(fields[12])) / ticksPerSecond;
  assert.ok(Number.isFinite(cpu), `missing CPU time for process ${row.pid}`);
  return { ...row, cpu };
}
function tree(rootPid, table = processTable()) {
  const pids = new Set([rootPid]);
  for (let grew = true; grew;) { grew = false; for (const row of table) if (!pids.has(row.pid) && pids.has(row.ppid)) { pids.add(row.pid); grew = true; } }
  const rows = table.filter((row) => pids.has(row.pid)).map(measuredRow).filter(Boolean);
  return { cpu: rows.reduce((sum, row) => sum + row.cpu, 0), rss: rows.reduce((sum, row) => sum + row.rss, 0), processes: rows.length, rows };
}
// CPU % of each process over the window, by a short name for its command.
function perProcess(before, after, wall) {
  const start = new Map(before.rows.map((row) => [row.pid, row.cpu]));
  const name = (command) => (/--type=(\S+)/.exec(command)?.[1] || command.split(' ').find((part) => /server\.mjs|watcher|AutohandComputerUse|cua-driver|Chrome$/.test(part)) || command.split(' ')[0]).split('/').pop();
  return after.rows.map((row) => ({ name: `${name(row.command)} ${row.pid}`, cpu: Math.round((row.cpu - (start.get(row.pid) ?? 0)) / wall * 1000) / 10, rssMB: mb(row.rss) }))
    .sort((a, b) => b.cpu - a.cpu);
}
const bridgePid = (port) => Number(execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' }).trim().split('\n')[0]);
const browserPid = (debugOrigin) => Number(execFileSync('lsof', ['-nP', `-iTCP:${new URL(debugOrigin).port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' }).trim().split('\n')[0]);

let probeFile = '';
// Every node process in the bridge tree (the broker, the private runtime it
// forks, and their node children) writes a snapshot every five seconds; take
// the first round written after now and add them up. Timers are kept per
// process; requests are the broker's, which sees every request the app makes.
async function probe() {
  const asked = Date.now();
  const directory = join(probeFile, '..'), prefix = probeFile.split('/').pop() + '-';
  await writeFile(`${probeFile}.gc`, String(asked));
  await delay(5500);
  const snapshots = [];
  for (const name of await readdir(directory)) if (name.startsWith(prefix) && name.endsWith('.json')) {
    const data = JSON.parse(await readFile(join(directory, name), 'utf8'));
    try { process.kill(data.pid, 0); } catch { continue; }
    if (data.at >= asked) snapshots.push(data);
  }
  assert.ok(snapshots.length, 'idle probe snapshots');
  const label = (data) => /server\.mjs --host \S+ --port 0/.test(data.role) ? 'runtime' : /server\.mjs/.test(data.role) ? 'broker' : data.role.split(' ')[0].split('/').pop().replace(/\.mjs$/, '');
  const broker = snapshots.find((data) => label(data) === 'broker') || snapshots[0];
  const timers = {}, eventLoop = { idle: 0, active: 0 }, memory = {};
  for (const data of snapshots) {
    const who = label(data);
    for (const [key, value] of Object.entries(data.timers)) timers[`${who} ${key}`] = value;
    eventLoop.idle += data.eventLoop.idle; eventLoop.active += data.eventLoop.active;
    memory[who] = data.memory;
  }
  const at = snapshots.reduce((total, data) => total + data.at, 0) / snapshots.length;
  return { at, timers, requests: broker.requests, eventLoop, memory, handles: Object.fromEntries(snapshots.map((data) => [label(data), data.handles])) };
}
function diff(after, before) {
  const out = {};
  for (const [key, value] of Object.entries(after)) { const delta = value - (before[key] || 0); if (delta) out[key] = delta; }
  return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1]));
}
function summarizeProfile(label, profile) {
  const byId = new Map(profile.nodes.map((node) => [node.id, node]));
  const self = new Map();
  profile.samples.forEach((id, index) => {
    const frame = byId.get(id).callFrame;
    const key = `${frame.functionName || '(anonymous)'} ${frame.url.replace(/^.*\/(node_modules|src|server|assets)\//, '$1/')}:${frame.lineNumber + 1}`;
    self.set(key, (self.get(key) || 0) + (profile.timeDeltas[index] || 0));
  });
  const total = [...self.values()].reduce((a, b) => a + b, 0);
  const busy = [...self].filter(([key]) => !/^\((idle|program|garbage collector)\)/.test(key)).reduce((a, [, value]) => a + value, 0);
  console.log(`${label}: ${(busy / 1000).toFixed(0)} ms busy of ${(total / 1000).toFixed(0)} ms`);
  for (const [key, micros] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 20)) console.log(`  ${(micros / 1000).toFixed(0).padStart(6)} ms  ${(micros / total * 100).toFixed(1).padStart(5)}%  ${key}`);
}
const sum = (object) => Object.values(object).reduce((total, value) => total + value, 0);
const mb = (bytes) => Math.round(bytes / 1048576 * 10) / 10;

const probeUrl = new URL('./lib/idle-probe.mjs', import.meta.url).href;
const bridge = await startBridge({
  // --dev serves unminified sources (for --cpu-profile names); the check uses the built app.
  development: Boolean(args.dev),
  prepare: async (directory) => {
    probeFile = join(directory, 'idle-probe.json');
    return { NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --expose-gc --import ${probeUrl}`.trim(), AUTOHAND_IDLE_PROBE_OUT: probeFile };
  },
});
let browser;
// An interrupted measurement still stops its bridge, runtime and browser.
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void Promise.allSettled([browser?.close(), bridge.close()]).then(() => process.exit(130)); });
try {
  // ---------- fixture: 30 members, four group chats with history ----------
  const members = Array.from({ length: MEMBER_COUNT }, (_, index) => memberFixture({
    id: `asq_idle_${String(index + 1).padStart(2, '0')}`, name: `Member ${index + 1}`, role: ['Engineer', 'Designer', 'QA', 'Writer', 'PM'][index % 5],
    workspace: bridge.directory, projects: [{ path: bridge.directory }],
  }));
  await seedOwnedCanonicalFixture(bridge.origin, { agents: members });
  const groupIds = [];
  for (const [name, size] of GROUPS) {
    const created = await bridge.api('/api/group-chats', 'POST', { name, memberIds: members.slice(0, size).map((member) => member.id), requestId: `idle-${name}` });
    assert.ok(created.success, `group ${name}: ${created.error}`);
    groupIds.push([created.data.id, size]);
  }
  const state = (await bridge.api('/api/channels')).data;
  const start = Date.parse('2026-11-20T09:00:00Z');
  for (const [channelId, size] of groupIds) {
    for (let index = 0; index < HISTORY_PER_GROUP; index += 1) {
      const member = members[index % size];
      const at = new Date(start + index * 60_000).toISOString();
      state.messages.push(index % 3 === 0
        ? { id: `${channelId}-m${index}`, channelId, role: 'user', authorName: 'You', body: `Question ${index}: how is the release going?`, status: 'complete', createdAt: at, updatedAt: at }
        : { id: `${channelId}-m${index}`, channelId, role: 'agent', agentId: member.id, authorName: member.name, body: `Reply ${index} from ${member.name}. `.repeat(6), status: 'complete', createdAt: at, updatedAt: at });
    }
  }
  const saved = await bridge.api('/api/channels/sync', 'PUT', { channels: state.channels, threads: state.threads, messages: state.messages, deletedChannelIds: state.deletedChannelIds });
  assert.ok(saved.success, `history seed: ${saved.error}`);
  const seeded = (await bridge.api('/api/channels')).data;
  assert.equal(Object.keys(seeded.agentChannelAccess).length, MEMBER_COUNT, 'thirty members are registered');
  assert.equal(seeded.messages.filter((message) => groupIds.some(([id]) => id === message.channelId)).length, GROUPS.length * HISTORY_PER_GROUP, 'group history is saved');

  // ---------- open the app like the desktop shell does ----------
  const port = Number(new URL(bridge.origin).port);
  const bridgeRoot = bridgePid(port);
  let browserRoot = 0;
  if (withBrowser) {
    browser = await startBrowser();
    // --listener-trace: count listeners added and not removed, by type and
    // the app frame that added them (for finding a leak the metrics show).
    if (args['listener-trace']) await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      const live = new Map(); window.__idleListeners = live;
      const key = (target, type) => { const frame = (new Error().stack.split('\\n').slice(2).find(line => /assets\\/|src\\//.test(line)) || '').trim().replace(/^at /, '').slice(0, 140); return (target?.constructor?.name || '?') + ' ' + type + ' ' + frame; };
      const add = EventTarget.prototype.addEventListener, remove = EventTarget.prototype.removeEventListener, ids = new WeakMap();
      EventTarget.prototype.addEventListener = function (type, listener, options) { if (listener) { const k = key(this, type); let m = ids.get(this); if (!m) ids.set(this, m = new Map()); const id = type + '|' + (typeof options === 'object' ? !!options?.capture : !!options); let s = m.get(id); if (!s) m.set(id, s = new Map()); if (!s.has(listener)) { s.set(listener, k); live.set(k, (live.get(k) || 0) + 1); } } return add.call(this, type, listener, options); };
      EventTarget.prototype.removeEventListener = function (type, listener, options) { const s = ids.get(this)?.get(type + '|' + (typeof options === 'object' ? !!options?.capture : !!options)); const k = s?.get(listener); if (k) { s.delete(listener); live.set(k, live.get(k) - 1); } return remove.call(this, type, listener, options); };
    })();` });
    await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: `if(location.origin===${JSON.stringify(bridge.origin)}){const context=${JSON.stringify((await bridge.api('/api/ownership/context')).data)};localStorage.setItem('autohandSquad.owner.v1.'+context.storageKey+'.'+encodeURIComponent('autohandSquad.v1.onboarding'),JSON.stringify({version:1,status:'skipped'}));}` });
    await browser.navigate(`${bridge.origin}/channels/${encodeURIComponent(groupIds[3][0])}`);
    await until(() => browser.evaluate(`document.body.textContent.includes('Member 30') && !document.getElementById('boot')`), 'the app renders the 30-member squad', 60000);
    browserRoot = browserPid(browser.debugOrigin);
  }
  console.log(`Seeded ${MEMBER_COUNT} members, ${GROUPS.length} group chats x ${HISTORY_PER_GROUP} messages; ${withBrowser ? 'app open in headless Chrome' : 'no browser'}. Warming up ${warmupSeconds}s, then idle for ${minutes} min.`);
  await delay(warmupSeconds * 1000);

  // ---------- idle window ----------
  // The page's own counters: layouts, style recalcs, task time, DOM nodes,
  // listeners and JS heap, so a leak or a render loop shows up by name.
  const pageMetrics = async () => withBrowser ? await browser.send('HeapProfiler.collectGarbage', {}, 60_000).then(() => browser.send('Performance.getMetrics')).then(({ metrics }) => Object.fromEntries(metrics.map(({ name, value }) => [name, value]))) : null;
  if (withBrowser) await browser.send('Performance.enable');
  const m0 = await pageMetrics();
  const l0 = args['listener-trace'] ? await browser.evaluate('Object.fromEntries(window.__idleListeners)') : null;
  const p0 = await probe();
  const t0 = processTable(), w0 = Date.now();
  if (process.env.AUTOHAND_IDLE_TRACE) console.error('[idle] window start', new Date(w0).toISOString());
  const b0 = tree(bridgeRoot, t0), c0 = withBrowser ? tree(browserRoot, t0) : null;
  const samples = [];
  const end = Date.now() + minutes * 60_000;
  while (Date.now() < end) {
    await delay(Math.min(15_000, Math.max(0, end - Date.now())));
    const table = processTable(); const b = tree(bridgeRoot, table); const c = withBrowser ? tree(browserRoot, table) : null;
    samples.push({ t: Math.round((Date.now() - w0) / 1000), bridgeCpu: b.cpu, bridgeRss: b.rss, browserCpu: c?.cpu ?? 0, browserRss: c?.rss ?? 0 });
  }
  const p1 = await probe();
  const m1 = await pageMetrics();
  if (l0) {
    const l1 = await browser.evaluate('Object.fromEntries(window.__idleListeners)');
    console.log('Listeners added and not removed during the window:');
    for (const [key, count] of Object.entries(diff(l1, l0)).slice(0, 15)) console.log(`  ${String(count).padStart(6)}  ${key}`);
  }
  const t1 = processTable(), wall = (Date.now() - w0) / 1000;
  const b1 = tree(bridgeRoot, t1), c1 = withBrowser ? tree(browserRoot, t1) : null;
  const probeMinutes = (p1.at - p0.at) / 60_000;
  const perMinute = (count) => Math.round(count / probeMinutes * 10) / 10;
  const timers = diff(p1.timers, p0.timers), requests = diff(p1.requests, p0.requests);
  const report = {
    method: `${ticksPerSecond === null ? 'ps' : '/proc'} cumulative CPU over ${Math.round(wall)}s idle after ${warmupSeconds}s warm-up; ${MEMBER_COUNT} members, ${GROUPS.length} groups x ${HISTORY_PER_GROUP} messages; ${withBrowser ? 'headless Chrome on the app' : 'bridge only'}`,
    node: process.version, platform: `${process.platform}-${process.arch}`,
    bridge: {
      cpuPercent: Math.round((b1.cpu - b0.cpu) / wall * 1000) / 10,
      eventLoopUtilization: Math.round(((p1.eventLoop.active - p0.eventLoop.active) / ((p1.eventLoop.active - p0.eventLoop.active) + (p1.eventLoop.idle - p0.eventLoop.idle))) * 10000) / 100,
      processes: b1.processes, rssStartMB: mb(b0.rss), rssEndMB: mb(b1.rss), heapStartMB: mb(sum(Object.fromEntries(Object.entries(p0.memory).map(([k, v]) => [k, v.heapUsed])))), heapEndMB: mb(sum(Object.fromEntries(Object.entries(p1.memory).map(([k, v]) => [k, v.heapUsed])))),
      heapByProcessMB: Object.fromEntries(Object.entries(p1.memory).map(([key, value]) => [key, `${mb(p0.memory[key]?.heapUsed || 0)} -> ${mb(value.heapUsed)}`])),
      timersPerMinute: perMinute(sum(timers)), requestsPerMinute: perMinute(sum(requests)),
      timers: Object.fromEntries(Object.entries(timers).map(([key, value]) => [key, perMinute(value)])),
      requests: Object.fromEntries(Object.entries(requests).map(([key, value]) => [key, perMinute(value)])),
      handles: p1.handles,
    },
    browser: withBrowser ? {
      cpuPercent: Math.round((c1.cpu - c0.cpu) / wall * 1000) / 10, processes: c1.processes, rssStartMB: mb(c0.rss), rssEndMB: mb(c1.rss),
      byProcess: perProcess(c0, c1, wall),
      // The busiest renderer is the page; the others are Chrome's own.
      pageCpuPercent: Math.max(0, ...perProcess(c0, c1, wall).filter((row) => row.name.startsWith('renderer ')).map((row) => row.cpu)),
      page: {
        layoutsPerMinute: Math.round((m1.LayoutCount - m0.LayoutCount) / (wall / 60) * 10) / 10,
        styleRecalcsPerMinute: Math.round((m1.RecalcStyleCount - m0.RecalcStyleCount) / (wall / 60) * 10) / 10,
        taskPercent: Math.round((m1.TaskDuration - m0.TaskDuration) / wall * 1000) / 10,
        scriptPercent: Math.round((m1.ScriptDuration - m0.ScriptDuration) / wall * 1000) / 10,
        nodes: `${m0.Nodes} -> ${m1.Nodes}`, listeners: `${m0.JSEventListeners} -> ${m1.JSEventListeners}`,
        jsHeapMB: `${mb(m0.JSHeapUsedSize)} -> ${mb(m1.JSHeapUsedSize)}`, jsHeapGrowthMB: mb(m1.JSHeapUsedSize - m0.JSHeapUsedSize),
      },
      // CSS animations and transitions that never end keep the compositor
      // drawing frames while nothing changes.
      runningAnimations: await browser.evaluate(`document.getAnimations().filter(a => a.playState === 'running').map(a => (a.animationName || a.transitionProperty || 'animation') + ' on ' + (a.effect?.target?.getAttribute?.('class') || a.effect?.target?.tagName || '?').slice(0, 80))`),
    } : null,
    samples,
  };
  report.bridge.byProcess = perProcess(b0, b1, wall);
  console.log(JSON.stringify({ ...report, samples: undefined }, null, 2));
  if (args.json) await writeFile(args.json, JSON.stringify(report, null, 2));

  // --cpu-profile=<file>: after the window, profile the idle page and every
  // bridge process for 30 s and print where each spends its time (self time).
  if (args['cpu-profile']) {
    await writeFile(`${probeFile}.profile`, '30000');
    if (withBrowser) { await browser.send('Profiler.enable'); await browser.send('Profiler.setSamplingInterval', { interval: 500 }); await browser.send('Profiler.start'); }
    await delay(30_000);
    if (withBrowser) {
      const { profile } = await browser.send('Profiler.stop', {}, 60_000);
      await writeFile(args['cpu-profile'], JSON.stringify(profile));
      summarizeProfile('Page main thread', profile);
    }
    await delay(7_000);
    const directory = join(probeFile, '..'), prefix = probeFile.split('/').pop() + '-';
    for (const name of await readdir(directory)) if (name.startsWith(prefix) && name.endsWith('.cpuprofile')) {
      const profile = JSON.parse(await readFile(join(directory, name), 'utf8'));
      await writeFile(args['cpu-profile'].replace(/(\.cpuprofile)?$/, `-${name.slice(prefix.length)}`), JSON.stringify(profile));
      summarizeProfile(`Bridge process ${name.slice(prefix.length)}`, profile);
    }
  }

  if (!reportOnly) {
    const failures = [];
    if (report.bridge.cpuPercent > BUDGET.bridgeCpuPercent) failures.push(`bridge CPU ${report.bridge.cpuPercent}% > ${BUDGET.bridgeCpuPercent}%`);
    if (report.bridge.timersPerMinute > BUDGET.bridgeTimersPerMinute) failures.push(`bridge timers ${report.bridge.timersPerMinute}/min > ${BUDGET.bridgeTimersPerMinute}/min`);
    if (withBrowser && report.bridge.requestsPerMinute > BUDGET.bridgeRequestsPerMinute) failures.push(`app requests ${report.bridge.requestsPerMinute}/min > ${BUDGET.bridgeRequestsPerMinute}/min`);
    if (withBrowser && report.browser.page.styleRecalcsPerMinute > BUDGET.pageStyleRecalcsPerMinute) failures.push(`page style recalcs ${report.browser.page.styleRecalcsPerMinute}/min > ${BUDGET.pageStyleRecalcsPerMinute}/min`);
    if (withBrowser && report.browser.page.taskPercent > BUDGET.pageTaskPercent) failures.push(`page main-thread time ${report.browser.page.taskPercent}% > ${BUDGET.pageTaskPercent}%`);
    if (withBrowser && report.browser.pageCpuPercent > BUDGET.pageCpuPercent) failures.push(`page process CPU ${report.browser.pageCpuPercent}% > ${BUDGET.pageCpuPercent}%`);
    if (withBrowser && report.browser.page.jsHeapGrowthMB > BUDGET.heapGrowthMB) failures.push(`page heap grew ${report.browser.page.jsHeapGrowthMB} MB > ${BUDGET.heapGrowthMB} MB`);
    if (report.bridge.heapEndMB - report.bridge.heapStartMB > BUDGET.heapGrowthMB) failures.push(`bridge heap grew ${Math.round((report.bridge.heapEndMB - report.bridge.heapStartMB) * 10) / 10} MB > ${BUDGET.heapGrowthMB} MB`);
    if (failures.length) { console.error(`Idle budget exceeded:\n  ${failures.join('\n  ')}`); process.exitCode = 1; }
    else console.log(`Idle budget held: bridge ${report.bridge.cpuPercent}% CPU, ${report.bridge.timersPerMinute} timers/min, ${report.bridge.requestsPerMinute} requests/min${withBrowser ? `, page ${report.browser.page.styleRecalcsPerMinute} style recalcs/min and ${report.browser.page.taskPercent}% main-thread time, page process ${report.browser.pageCpuPercent}% CPU (browser tree ${report.browser.cpuPercent}%)` : ''}.`);
  }
} finally {
  await browser?.close();
  await bridge.close();
}
