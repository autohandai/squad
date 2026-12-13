// What another program of the same user can get out of a running bridge
// (ADR-0311). Real broker and worker on an isolated bridge; no turn is sent, so
// no engine runs. Needs the hermetic harness (ADR-0302): without it a check
// bridge inherits this shell's environment, so it refuses to start.
//
//   node scripts/check-bridge-secrets.mjs
//   BRIDGE_SECRETS_CWD=<other checkout> node ...   another checkout's server
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { startBridge } from './lib/reliability-browser.mjs';
import { prepareModelRoutingFixture } from './lib/model-routing-fixtures.mjs';

if (process.platform !== 'darwin') { console.log('SKIP bridge secrets: macOS only (ps, lsof).'); process.exit(0); }
if (!existsSync(new URL('./lib/hermetic.mjs', import.meta.url))) { console.error('REFUSED: needs scripts/lib/hermetic.mjs (ADR-0302).'); process.exit(2); }
const cwd = process.env.BRIDGE_SECRETS_CWD || process.cwd();
let failed = 0, passed = 0;
const check = async (name, run) => {
  try { await run(); passed += 1; console.log(`ok   ${name}`); }
  catch (error) { failed += 1; console.log(`FAIL ${name}\n     ${String(error.message).split('\n').slice(0, 6).join('\n     ')}`); }
};
const read = (file, args) => { try { return execFileSync(file, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }); } catch (error) { return String(error.stdout || ''); } };
const listening = pid => [...read('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-Fn']).matchAll(/^n(.*)$/gm)].map(row => row[1]).sort();

const bridge = await startBridge({ prepare: prepareModelRoutingFixture, cwd, development: false });
try {
  const { pid } = await (await fetch(`${bridge.origin}/api/health`)).json();
  // The bridge's own child, never a process found by its name.
  const worker = Number(read('/bin/ps', ['-Ao', 'pid=,ppid=,command=']).split('\n').map(line => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).find(row => row && Number(row[2]) === pid && /server\.mjs/.test(row[3]))?.[1] || 0);
  assert.ok(pid && worker, 'the bridge and its worker were found');
  // SIGUSR1 makes Node open its debugger. Looks only at the listening ports of
  // this check's own two processes.
  await check('debugger: a signal opens no debugger in the bridge or its worker', async () => {
    const free = await new Promise(done => { const probe = createServer().once('error', () => done(false)).listen(9229, '127.0.0.1', () => probe.close(() => done(true))); });
    assert.equal(free, true, 'inconclusive: something else holds port 9229');
    for (const target of [pid, worker]) {
      const before = listening(target);
      assert.ok(before.length, 'lsof saw this process listening');
      process.kill(target, 'SIGUSR1');
      await new Promise(done => setTimeout(done, 1500));
      assert.deepEqual(listening(target), before, target === pid ? 'the bridge opened a debugger' : 'the worker opened a debugger');
    }
    assert.equal((await bridge.api('/api/runtime')).success, true, 'and both still run');
  });
  // Past the broker, a caller also chooses the headers only the broker sets. The
  // token is the worker's whole door, so it must be nowhere a program can read.
  await check('worker: a program can’t find the token and call the worker past the broker', async () => {
    const environments = [pid, worker].map(target => read('/bin/ps', ['eww', '-o', 'command=', '-p', String(target)])).join('\n');
    assert.match(environments, /AUTOHAND_SQUAD_WORKER_CONTEXT=/, 'the attack read the worker’s environment');
    const port = listening(worker)[0]?.split(':').at(-1);
    assert.ok(port, 'the attack found the worker’s port');
    const generation = (await (await fetch(`${bridge.origin}/api/ownership/context`)).json()).data.generation;
    const tries = [...new Set([...(environments.match(/\b[a-f0-9]{64}\b/g) || []), 'f'.repeat(64), ''])];
    const statuses = [];
    for (const token of tries) statuses.push((await fetch(`http://127.0.0.1:${port}/api/runtime`, { headers: { 'x-squad-worker-token': token, 'x-squad-context': generation } })).status);
    assert.ok(statuses.every(status => status === 401), `the worker answered: ${statuses}`);
    assert.doesNotMatch(environments, /AUTOHAND_SQUAD_WORKER_TOKEN=/);
  });
  console.log(`${failed ? 'FAIL' : 'PASS'} bridge secrets: ${passed} passed, ${failed} failed. No turn was sent.`);
} catch (error) { console.error(bridge.logs.slice(-3000)); throw error; } finally { await bridge.close(); }
if (failed) process.exit(1);
