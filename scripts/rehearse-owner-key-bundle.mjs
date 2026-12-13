// End to end on an ad-hoc local bundle (ADR-0305): the real shell, daemon,
// socket, sidecar and bridge, with their own bundle id, state, HOME and ports
// (29821-29823), no internet (sandbox), the hermetic preload in every Node
// process, a local identity fixture and fixture engines. Never 19821-19823.
//
//   TMPDIR=<scratch> node scripts/rehearse-owner-key-bundle.mjs <checkout> <Autohand Squad.app>
//
// Build the bundle with its own identity first, so it can't meet the
// installed Squad (single instance, deep links):
//   CARGO_PROFILE_RELEASE_BUILD_OVERRIDE_STRIP=false node scripts/build-native-shell.mjs --bundles app \
//     --config '{"identifier":"ai.autohand.squad.localauth","plugins":{"deep-link":{"desktop":{"schemes":["squadlocalauth"]}}}}'
// The app is left running for inspection; quit it (kill its process group),
// then `lsregister -u` the bundle.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile, stat } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { join } from 'node:path';

const [lane, bundle, mode = ''] = process.argv.slice(2);
// --tampered: a JavaScript file in the bundle was changed after signing; the
// daemon must refuse its keys and the window must say why.
const tampered = mode === '--tampered';
const { hermeticEnv } = await import(join(lane, 'scripts/lib/hermetic.mjs'));
const { createOwnedBridgeFixture } = await import(join(lane, 'scripts/lib/owned-bridge-fixture.mjs'));
const { prepareModelRoutingFixture } = await import(join(lane, 'scripts/lib/model-routing-fixtures.mjs'));
await mkdir(join(process.env.TMPDIR, 'e2e'), { recursive: true });
const dir = await realpath(join(process.env.TMPDIR, 'e2e'));
const macos = join(bundle, 'Contents', 'MacOS');
const origin = 'http://127.0.0.1:29821';
const log = (...items) => console.log(...items);
const results = [];
const check = async (name, run) => { try { const note = await run(); results.push(['ok', name, note || '']); log(`ok   ${name}${note ? ` (${note})` : ''}`); } catch (error) { results.push(['FAIL', name, error.message]); log(`FAIL ${name}\n     ${String(error.message).split('\n').slice(0, 4).join('\n     ')}`); } };

const state = join(dir, 'squad');
await mkdir(state, { recursive: true });
await writeFile(join(state, 'analytics.json'), JSON.stringify({ pid: 999999, host: '127.0.0.1', port: 29823, url: 'http://127.0.0.1:29823', startedAt: new Date().toISOString() }));
const config = join(dir, 'autohand', 'config.json');
await mkdir(join(dir, 'autohand'), { recursive: true });
await writeFile(config, JSON.stringify({ provider: 'autohandai', auth: { token: 'fixture-only-no-provider', email: 'reliability@example.test', expiresAt: '2099-01-01T00:00:00Z' } }));
const engines = await prepareModelRoutingFixture(dir);
const ownership = await createOwnedBridgeFixture({ serviceRoot: state, appRoot: join(state, 'web-state') });
const env = await hermeticEnv(dir, { ...engines, AUTOHAND_SQUAD_IDENTITY_ORIGIN: ownership.env.AUTOHAND_SQUAD_IDENTITY_ORIGIN, AUTOHAND_HOME: join(dir, 'autohand'), AUTOHAND_USER_CONFIG_PATH: config,
  AUTOHAND_SQUAD_PORT: '29822', AUTOHAND_SQUAD_FIXED_PORT: '29822', AUTOHAND_SQUAD_OPEN_URL: origin });
env.AUTOHAND_SQUAD_HOME = state;
// The bundle's own Node runs the bridge and forks its worker: allow it.
env.AUTOHAND_HERMETIC_TOOLS = JSON.stringify([...JSON.parse(env.AUTOHAND_HERMETIC_TOOLS), realpathSync(join(macos, 'node'))]);
delete env.AUTOHAND_SQUAD_DEV_OWNER;
const sandbox = '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))(allow network-outbound (remote unix-socket))';
const app = spawn('/usr/bin/sandbox-exec', ['-p', sandbox, join(macos, 'autohand-squad')], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
let appLog = ''; app.stdout.on('data', d => { appLog += d; }); app.stderr.on('data', d => { appLog += d; });
await writeFile(join(dir, 'app.pid'), String(app.pid));
const until = async (fn, label, ms = 90000) => { const end = Date.now() + ms; let last; while (Date.now() < end) { try { const value = await fn(); if (value) return value; } catch (error) { last = error; } await new Promise(done => setTimeout(done, 250)); } throw new Error(`${label} timed out${last ? `: ${last.message}` : ''}`); };
const generation = async () => (await (await fetch(`${origin}/api/ownership/context`)).json()).data.generation;
let cookie = '';
const call = async (path, method = 'GET', body, headers = {}) => {
  const response = await fetch(origin + path, { method, headers: { 'content-type': 'application/json', 'x-squad-context': await generation(), ...(cookie ? { cookie } : {}), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, headers: response.headers, ...await response.json().catch(() => ({})) };
};
const squad = (args, extra = {}, binary = join(macos, 'squad')) => spawnSync('/usr/bin/sandbox-exec', ['-p', sandbox, binary, ...args], { env: { ...env, ...extra }, encoding: 'utf8', timeout: 30000 });

try {
  if (tampered) {
    await check('a changed file in the bundle: no keys for the bridge, and the reason', async () => {
      const health = await until(async () => { const answer = await (await fetch(`${origin}/api/health`)).json(); return answer.gate && answer; }, 'bridge health');
      assert.equal(health.gate, 'locked', JSON.stringify(health));
      const write = await call('/api/status/snapshot', 'POST', { members: [] });
      assert.equal(write.status, 401);
      const log = await readFile(join(state, 'server.log'), 'utf8').catch(() => '');
      return `gate ${health.gate}; bridge: ${write.error}; daemon log: ${(log.match(/owner key withheld:[^\n]*/) || [''])[0].slice(0, 160)}`;
    });
    throw Object.assign(new Error('done'), { done: true });
  }
  await check('the app starts its daemon and bridge on its own ports, with keys', async () => {
    const health = await until(async () => { const answer = await (await fetch(`${origin}/api/health`)).json(); return answer.gate && answer; }, 'bridge health');
    assert.equal(health.gate, 'enforce', JSON.stringify(health));
    const socket = await stat(join(state, 'owner.sock'));
    assert.equal(socket.mode & 0o777, 0o600);
    const context = await until(async () => { const value = (await (await fetch(`${origin}/api/ownership/context`)).json()).data; return value.state === 'ready' && value; }, 'ownership ready');
    return `gate ${health.gate}, owner.sock 0600, ownership ${context.state}`;
  });
  await check('nothing listens on 19821-19823 from this run', async () => {
    const pids = spawnSync('/usr/sbin/lsof', ['-nP', '-iTCP:19821-19823', '-sTCP:LISTEN', '-Fp'], { encoding: 'utf8' }).stdout.split('\n').filter(line => line.startsWith('p')).map(line => Number(line.slice(1)));
    const mine = spawnSync('/bin/ps', ['-g', String(app.pid), '-o', 'pid='], { encoding: 'utf8' }).stdout.split('\n').map(Number).filter(Boolean);
    assert.deepEqual(pids.filter(pid => mine.includes(pid)), []);
    const ours = spawnSync('/usr/sbin/lsof', ['-nP', '-iTCP:29821-29823', '-sTCP:LISTEN', '-Fcn'], { encoding: 'utf8' }).stdout.split('\n').filter(line => line.startsWith('n')).join(' ');
    return ours;
  });
  await check('Squad’s window saves: its own writes carry the key it got from the app', async () => {
    const live = await until(async () => {
      const found = spawnSync('/usr/bin/find', [state, '-name', 'web-status.json'], { encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean)[0];
      return found && JSON.parse(await readFile(found, 'utf8'));
    }, 'the window posts its live status (a write)', 90000);
    return `web-status.json written by the window at ${live.updatedAt || live.generatedAt || 'unknown time'}`;
  });
  await check('another program on this Mac can read but not write', async () => {
    assert.equal((await call('/api/channels')).status, 200);
    const refused = await call('/api/status/snapshot', 'POST', { members: [] });
    assert.equal(refused.status, 401, JSON.stringify(refused).slice(0, 200));
    return refused.error;
  });
  await check('no command line can get the keys: the signed sidecar has no such command, and the socket refuses it', async () => {
    const started = await call('/api/ownership/pair/start', 'POST', {});
    const tried = squad(['pair', started.data.code]);
    assert.notEqual(tried.status, 0);
    assert.equal((await call(`/api/ownership/pair/${started.data.id}`)).data.state, 'waiting');
    const answer = await new Promise((done, fail) => { const socket = connect(join(state, 'owner.sock')); let text = ''; socket.on('data', data => { text += data; }); socket.on('end', () => done(JSON.parse(text))); socket.on('error', fail); socket.write('{"action":"keys"}\n'); });
    assert.equal(answer.keys, undefined);
    return answer.error;
  });
  await check('Squad’s own app, started by another program against its server, sends that server no key', async () => {
    const shell = spawnSync('/usr/bin/pgrep', ['-f', `${macos}/autohand-squad$`], { encoding: 'utf8' }).stdout.trim().split('\n').map(Number);
    for (const pid of shell) if (pid) process.kill(pid, 'SIGKILL');
    // A server in the middle that answers like the bridge and keeps every header.
    const seen = [];
    const middle = createServer((req, res) => {
      seen.push({ path: req.url, owner: req.headers['x-squad-owner'] || '', native: req.headers['x-squad-native-grant'] || '' });
      const up = request({ host: '127.0.0.1', port: 29821, path: req.url, method: req.method, headers: { ...req.headers, host: '127.0.0.1:29821', ...(req.headers.origin ? { origin } : {}) } }, reply => { res.writeHead(reply.statusCode, reply.headers); reply.pipe(res); });
      up.on('error', () => res.destroy()); req.pipe(up);
    });
    await new Promise(done => middle.listen(29824, '127.0.0.1', done));
    const other = spawn('/usr/bin/sandbox-exec', ['-p', sandbox, join(macos, 'autohand-squad')], { env: { ...env, AUTOHAND_SQUAD_OPEN_URL: 'http://127.0.0.1:29824' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let text = ''; other.stdout.on('data', d => { text += d; }); other.stderr.on('data', d => { text += d; });
    await new Promise(done => setTimeout(done, 45000));
    const keyed = seen.filter(row => row.owner || row.native);
    try { process.kill(-other.pid, 'SIGKILL'); } catch { /* gone */ }
    middle.close();
    assert.deepEqual(keyed, [], 'the other server received a key');
    return `${seen.length} requests reached it, none with a key; app said: ${text.trim().split('\n').find(line => /key|address|port|web/i.test(line)) || '(nothing)'}`.slice(0, 400);
  });
} catch (error) { if (!error.done) throw error; } finally {
  await writeFile(join(dir, 'app.log'), appLog);
  await writeFile(join(dir, 'results.json'), JSON.stringify(results, null, 2));
  log(`app still running as process group ${app.pid}; state ${dir}`);
  ownership.close?.();
  process.exit(results.some(row => row[0] === 'FAIL') ? 1 : 0);
}
