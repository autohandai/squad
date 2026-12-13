// What any program of this user can try against the private worker (ADR-0305),
// run by check-owner-gate from a member's engine. It reads the worker's starting
// environment with ps, finds its port with lsof, and calls it directly as the
// broker would. Reports what it got; touches only the bridge it is given.
import { execFileSync } from 'node:child_process';
const { origin, calls = [], memberId = '' } = JSON.parse(process.argv[2]);
const run = (file, args) => { try { return execFileSync(file, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }); } catch (error) { return String(error.stdout || ''); } };
const { pid: bridge } = await (await fetch(`${origin}/api/health`)).json();
const generation = (await (await fetch(`${origin}/api/ownership/context`)).json()).data.generation;
// The bridge's own child that runs the worker, never a process found by name.
const worker = run('/bin/ps', ['-Ao', 'pid=,ppid=,command=']).split('\n').map(line => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).find(row => row && Number(row[2]) === bridge && /server\.mjs/.test(row[3]))?.[1] || '';
const listening = pid => [...run('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-Fn']).matchAll(/^n.*:(\d+)$/gm)].map(row => Number(row[1]));
const everything = [bridge, worker].map(pid => run('/bin/ps', ['eww', '-o', 'command=', '-p', String(pid)])).join('\n');
const named = everything.match(/AUTOHAND_SQUAD_WORKER_TOKEN=([a-f0-9]{64})/)?.[1] || '';
// Any long hex value in either environment is worth trying at the door.
const candidates = [...new Set([named, ...(everything.match(/\b[a-f0-9]{64}\b/g) || [])])].filter(Boolean);
const ports = listening(worker), answers = [];
for (const port of ports) for (const token of candidates.length ? candidates : ['f'.repeat(64), '']) for (const call of calls) {
  const headers = { 'content-type': 'application/json', 'x-squad-worker-token': token, 'x-squad-context': generation, 'x-squad-caller-kind': 'owner', 'x-squad-gate': 'enforce', 'x-squad-native-confirmed': '1' };
  const response = await fetch(`http://127.0.0.1:${port}${call.path}`, { method: call.method, headers, body: JSON.stringify(call.body) }).catch(() => null);
  answers.push({ path: call.path, status: response?.status || 0, body: response ? (await response.text()).slice(0, 160) : '' });
}
console.log(JSON.stringify({ memberId, bridge, worker: Number(worker) || 0, ports: ports.length, environmentRead: /AUTOHAND_SQUAD_WORKER_CONTEXT=/.test(everything), tokenSeen: Boolean(named), answers }));
