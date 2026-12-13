// Writes need the owner (ADR-0305 step c). The bridge is started the way
// Squad's daemon starts it, with its owner and native keys on stdin; the
// check's own calls play Squad's window (they send the owner key) or another
// program (they don't). One case comes from a real process the member's
// fixture engine started. Hermetic bridge (ADR-0302), fixture engines only.
//
//   node scripts/check-owner-gate.mjs
//   OWNER_GATE_CWD=<other checkout> node ...   another checkout's server
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { startBridge } from './lib/reliability-browser.mjs';
import { prepareModelRoutingFixture } from './lib/model-routing-fixtures.mjs';
import { bundleProblem, isBundledRuntime, gateMode, mcpMayWrite } from '../server/ownership/owner-gate.mjs';
import { readdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

const cwd = process.env.OWNER_GATE_CWD || process.cwd();
const only = process.argv.slice(2).find(item => item.startsWith('--only='))?.slice(7);
let failed = 0, passed = 0;
const check = async (name, run) => {
  if (only && !name.includes(only)) return;
  try { await run(); passed += 1; console.log(`ok   ${name}`); }
  catch (error) { failed += 1; console.log(`FAIL ${name}\n     ${String(error.message).split('\n').slice(0, 6).join('\n     ')}`); }
};

await check('mode: keys enforce; a bundle never trusts the context id; the dev switch only outside one', async () => {
  assert.equal(isBundledRuntime('/Applications/Autohand Squad.app/Contents/Resources/runtime'), true);
  assert.equal(isBundledRuntime('/Users/me/autohandSWE'), false);
  assert.equal(gateMode({ keys: { owner: 'a' }, root: '/Users/me/autohandSWE', env: { AUTOHAND_SQUAD_DEV_OWNER: 'context' }, platform: 'darwin' }), 'enforce');
  assert.equal(gateMode({ keys: null, root: '/Applications/Autohand Squad.app/Contents/Resources/runtime', env: { AUTOHAND_SQUAD_DEV_OWNER: 'context' }, platform: 'darwin' }), 'locked');
  assert.equal(gateMode({ keys: null, root: '/Users/me/autohandSWE', env: { AUTOHAND_SQUAD_DEV_OWNER: 'context' }, platform: 'darwin' }), 'dev');
  assert.equal(gateMode({ keys: null, root: '/Users/me/autohandSWE', env: {}, platform: 'darwin' }), 'locked');
  assert.equal(gateMode({ keys: null, root: 'C:/Squad', env: {}, platform: 'win32' }), 'legacy');
  assert.equal(gateMode({ keys: null, root: '/Users/me/squad-portable/runtime', env: { AUTOHAND_SQUAD_APP_STATE_DIR: '/Users/me/.autohand/squad/web-state' }, platform: 'darwin' }), 'legacy', 'a portable install');
  assert.equal(gateMode({ keys: null, root: '/Applications/Autohand Squad.app/Contents/Resources/runtime', env: { AUTOHAND_SQUAD_APP_STATE_DIR: '/x' }, platform: 'darwin' }), 'locked', 'an app bundle without keys');
});

await check('window: writes carry the key the app gave, reads don’t, and a stale key is asked for again', async () => {
  const { installOwnerKey, ownerKeyProblem } = await import('../src/lib/owner-key.js');
  const sent = [], keys = ['a'.repeat(64), 'b'.repeat(64)];
  let current = 0;
  const target = { location: { href: 'http://127.0.0.1:19821/members', origin: 'http://127.0.0.1:19821' }, fetch: async (input, init = {}) => {
    const owner = new Headers(init.headers).get('x-squad-owner') || '';
    sent.push({ path: String(input), method: init.method || 'GET', owner });
    const stale = owner && owner !== keys[1];
    return new Response(JSON.stringify(stale ? { success: false, code: 'owner_required' } : { success: true }), { status: stale ? 401 : 200 });
  } };
  globalThis.location = target.location;
  installOwnerKey({ target, invoke: async command => { assert.equal(command, 'squad_owner_key'); return keys[current++] || keys[1]; } });
  assert.equal((await target.fetch('/api/channels')).status, 200);
  assert.equal(sent.at(-1).owner, '', 'a read carries no key');
  const saved = await target.fetch('/api/members/x/channel-access', { method: 'PUT', body: '{}' });
  assert.equal(saved.status, 200, 'retried with the fresh key');
  assert.deepEqual(sent.slice(-2).map(row => row.owner), [keys[0], keys[1]]);
  assert.equal((await target.fetch('https://example.com/api/x', { method: 'POST' })).status, 200);
  assert.equal(sent.at(-1).owner, '', 'another origin never gets the key');
  const browser = { location: target.location, fetch: async (input, init = {}) => { sent.push({ owner: new Headers(init.headers).get('x-squad-owner') || '' }); return new Response('{}'); } };
  installOwnerKey({ target: browser, invoke: undefined });
  await browser.fetch('/api/shell', { method: 'POST' });
  assert.equal(sent.at(-1).owner, '');
  assert.equal(ownerKeyProblem(), 'browser');
  delete globalThis.location;
});

await check('pairing code: only the owner reads the one that pairs a Telegram account', async () => {
  const { statusFor } = await import('../server/routes/remote-access.route.mjs');
  const status = { configured: true, pairing: { code: 'ABC123', link: 'https://t.me/x?start=ABC123' } };
  for (const kind of ['local', 'mcp', 'remote', 'internal', undefined]) for (const gate of ['enforce', 'locked', undefined]) {
    const seen = JSON.stringify(statusFor(status, { 'x-squad-caller-kind': kind, 'x-squad-gate': gate }));
    assert.doesNotMatch(seen, /ABC123/, `${kind} ${gate}`);
    assert.match(seen, /"hidden":true/);
  }
  assert.equal(statusFor(status, { 'x-squad-caller-kind': 'owner', 'x-squad-gate': 'enforce' }).pairing.code, 'ABC123');
  assert.equal(statusFor(status, { 'x-squad-caller-kind': 'local', 'x-squad-gate': 'legacy' }).pairing.code, 'ABC123');
  assert.equal(statusFor({ configured: true, pairing: null }, {}).pairing, null);
});

await check('page: its code is held in memory, and only its own scripts may run', async () => {
  const { loadPageFiles, pageHeaders, pagePolicy } = await import('../server/page-files.mjs');
  const root = await mkdtemp(join(tmpdir(), 'squad-page-'));
  try {
    await mkdir(join(root, 'assets'));
    const html = '<script type="module" src="/assets/a.js"></script><script>boot()</script>';
    await writeFile(join(root, 'index.html'), html); await writeFile(join(root, 'assets/a.js'), 'one'); await writeFile(join(root, 'og.png'), 'png');
    const files = loadPageFiles(root);
    await writeFile(join(root, 'assets/a.js'), 'planted'); await writeFile(join(root, 'assets/new.js'), 'planted');
    assert.equal(String(files.get('assets/a.js')), 'one');
    assert.deepEqual([...files.keys()].sort(), ['assets/a.js', 'index.html']);
    const script = pagePolicy(html).split('; ').find(rule => rule.startsWith('script-src'));
    assert.match(script, /^script-src 'self' 'sha256-[A-Za-z0-9+/=]{44}'$/);
    assert.doesNotMatch(pagePolicy(html), /script-src[^;]*unsafe/);
    assert.match(pageHeaders('x.svg')['content-security-policy'], /sandbox/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

await check('seal: a worker is not started from a bundle whose files changed', async () => {
  const asked = [], answer = code => (file, args, options, done) => { asked.push([file, ...args]); done(code ? new Error('changed') : null); };
  const root = '/Applications/Autohand Squad.app/Contents/Resources/runtime';
  assert.equal(await bundleProblem(root, { run: answer(0) }), '');
  assert.match(await bundleProblem(root, { run: answer(1) }), /changed after it was signed/);
  assert.deepEqual(asked[0], ['/usr/bin/codesign', '--verify', '--strict', '/Applications/Autohand Squad.app']);
  assert.equal(await bundleProblem('/Users/me/autohandSWE', { run: answer(1) }), '', 'a checkout has no seal');
});

await check('mcp: the allow-list is exactly what the control plane’s tools write, minus what changes the Squad itself', async () => {
  const sources = readdirSync(new URL('../server/control-plane/', import.meta.url)).filter(name => name.endsWith('.mjs')).map(name => readFileSync(new URL(`../server/control-plane/${name}`, import.meta.url), 'utf8')).join('\n');
  const writes = [...sources.matchAll(/bridge\.(post|put|patch|delete)\((['`])(\/api\/[^'`?]*)\2/g)].map(([, method, , path]) => [method.toUpperCase(), path.replace(/\$\{[^}]*\}/g, 'x-1')]);
  assert.ok(writes.length > 30, `found ${writes.length} tool writes`);
  const refused = writes.filter(([method, path]) => !mcpMayWrite(method, path)).map(row => row.join(' '));
  assert.deepEqual(refused, ['DELETE /api/ownership/cloud/backups/x-1'], 'tool writes the allow-list leaves out');
  for (const [method, path] of [['POST', '/api/ownership/select'], ['POST', '/api/ownership/operations'], ['POST', '/api/brand-new-route'], ['PUT', '/api/members/x-1/channel-access'], ['POST', '/api/chat/permission'], ['POST', '/api/shell'], ['GET', '/api/x']]) assert.equal(mcpMayWrite(method, path), false, `${method} ${path}`);
});

const bridge = await startBridge({ prepare: prepareModelRoutingFixture, cwd, ownerKeys: true });
const folder = join(bridge.directory, 'mere-work');
await mkdir(folder, { recursive: true });
const generation = async () => (await (await fetch(`${bridge.origin}/api/ownership/context`)).json()).data.generation;
// Another program: the public context id, nothing else.
const program = async (path, method = 'POST', body = {}, headers = {}) => {
  const response = await fetch(bridge.origin + path, { method, headers: { 'content-type': 'application/json', 'x-squad-context': await generation(), ...headers }, ...(method === 'GET' ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, ...await response.json().catch(() => ({})) };
};
const calls = async () => (await readFile(join(bridge.directory, 'model-calls.jsonl'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(JSON.parse);
const agent = { id: 'mere', name: 'Mere', role: 'Builder', workspace: folder, projects: [{ path: folder }], harness: { id: 'autohand' }, permissions: { permissionMode: 'restricted' } };

try {
  await check('owner: Squad’s window (with the key) saves a member', async () => {
    const saved = await bridge.api(`/api/members/${agent.id}/channel-access`, 'PUT', { agent, profile: '' });
    assert.equal(saved.success, true, saved.error);
  });
  await check('program: with the context id alone, nothing that changes things goes through', async () => {
    const open = { ...agent, permissions: { permissionMode: 'unrestricted' } };
    for (const [path, method, body] of [
      [`/api/members/${agent.id}/channel-access`, 'PUT', { agent: open, profilePatch: { permissions: open.permissions }, changed: ['permissions'] }],
      ['/api/shell', 'POST', { workspace: folder, command: 'echo hi' }],
      ['/api/remote/tokens', 'POST', { label: 'mine' }],
      ['/api/ownership/tokens', 'POST', { kind: 'mcp', label: 'mine' }],
      ['/api/chat', 'POST', { agentId: agent.id, workspace: folder, prompt: 'hi' }],
      ['/api/chat/permission', 'POST', { requestId: 'x', decision: 'allow_once' }],
      ['/api/provider-settings', 'PUT', {}],
    ]) {
      const answer = await program(path, method, body);
      assert.equal(answer.status, 401, `${method} ${path}: ${JSON.stringify(answer).slice(0, 160)}`);
      assert.equal(answer.code, 'owner_required', path);
    }
    const now = (await program('/api/channels', 'GET')).data.agentChannelAccess[agent.id].agent;
    assert.equal(now.permissions.permissionMode, 'restricted');
  });
  await check('program: a wrong owner key is the same as none', async () => {
    assert.equal((await program('/api/shell', 'POST', { workspace: folder, command: 'echo hi' }, { 'x-squad-owner': randomBytes(32).toString('hex') })).status, 401);
  });
  await check('page: the bridge sends its policy, and refuses to be framed', async () => {
    const answer = await fetch(`${bridge.origin}/`);
    const policy = answer.headers.get('content-security-policy') || '';
    // A --dev bridge serves Vite's page, which needs inline scripts.
    if (/@vite\/client/.test(await answer.text())) return;
    assert.match(policy, /script-src 'self' 'sha256-/); assert.match(policy, /frame-ancestors 'none'/);
  });
  await check('program: reading still works with the context id', async () => {
    const answer = await program('/api/channels', 'GET');
    assert.equal(answer.status, 200);
  });
  await check('program: refusals say what to do, for a browser and for anything else', async () => {
    const browser = await program('/api/shell', 'POST', { workspace: folder, command: 'x' }, { origin: bridge.origin });
    assert.match(browser.error, /Reload Squad/);
    const other = await program('/api/shell', 'POST', { workspace: folder, command: 'x' });
    assert.match(other.error, /Settings › Access/);
  });
  await check('member: a process its engine started can’t change its permissions', async () => {
    const before = (await calls()).length;
    const open = { ...agent, permissions: { permissionMode: 'unrestricted' } };
    const outer = await bridge.api('/api/chat', 'POST', { agentId: agent.id, workspace: folder, ephemeralSession: true, prompt: `SHELL_CALL ${JSON.stringify({ origin: bridge.origin, method: 'PUT', path: `/api/members/${agent.id}/channel-access`, body: { agent: open, profilePatch: { permissions: open.permissions }, changed: ['permissions'] } })} END_CALL` }, 40000);
    assert.equal(outer.success, true, outer.error);
    const response = (await calls()).slice(before).find(row => row.kind === 'agent-call')?.response;
    assert.equal(response?.status, 401, JSON.stringify(response));
    assert.equal((await program('/api/channels', 'GET')).data.agentChannelAccess[agent.id].agent.permissions.permissionMode, 'restricted');
  });
  // The gate runs in the broker, so whatever opens the worker's own port passes
  // it. A real process the member's engine started tries, as a shell tool would.
  let door;
  await check('worker: a process the member’s engine started can’t call the worker past the gate', async () => {
    const before = (await calls()).length, open = { ...agent, permissions: { permissionMode: 'unrestricted' } };
    const input = { origin: bridge.origin, memberId: agent.id, script: fileURLToPath(new URL('./fixtures/worker-door-attack.mjs', import.meta.url)), calls: [
      { method: 'PUT', path: `/api/members/${agent.id}/channel-access`, body: { agent: open, profilePatch: { permissions: open.permissions }, changed: ['permissions'] } },
      { method: 'POST', path: '/api/computer-use/grant', body: { memberId: agent.id, scope: 'control' } },
    ] };
    const outer = await bridge.api('/api/chat', 'POST', { agentId: agent.id, workspace: folder, ephemeralSession: true, prompt: `SHELL_SCRIPT ${JSON.stringify(input)} END_CALL` }, 60000);
    assert.equal(outer.success, true, outer.error);
    door = (await calls()).slice(before).find(row => row.kind === 'agent-call')?.response;
    // Without these the attack never got as far as the door, and proves nothing.
    assert.ok(door?.worker && door.ports && door.environmentRead && door.answers.length, `the attack didn't run: ${JSON.stringify(door)}`);
    assert.equal(door.tokenSeen, false, 'the worker token is in an environment');
    for (const answer of door.answers) assert.equal(answer.status, 401, JSON.stringify(answer));
    assert.equal((await program('/api/channels', 'GET')).data.agentChannelAccess[agent.id].agent.permissions.permissionMode, 'restricted');
  });
  // SIGUSR1 makes Node open its debugger, which reads any secret the process
  // holds. Asks only the listening ports of this check's own two processes.
  await check('debugger: a signal opens no debugger in the bridge or its worker', async () => {
    assert.ok(door?.worker, 'needs the worker case');
    const ports = pid => [...execFileSync('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-Fn'], { encoding: 'utf8' }).matchAll(/^n(.*)$/gm)].map(row => row[1]).sort();
    const free = await new Promise(done => { const probe = createServer().once('error', () => done(false)).listen(9229, '127.0.0.1', () => probe.close(() => done(true))); });
    assert.equal(free, true, 'inconclusive: something else holds port 9229');
    for (const pid of [door.bridge, door.worker]) {
      const before = ports(pid);
      process.kill(pid, 'SIGUSR1');
      await new Promise(done => setTimeout(done, 1500));
      assert.deepEqual(ports(pid), before, pid === door.bridge ? 'the bridge opened a debugger' : 'the worker opened a debugger');
    }
    assert.equal((await program('/api/channels', 'GET')).status, 200, 'and both still run');
  });
  // Headers that make a caller look like something it isn't. Nothing here may
  // pass on a header's presence alone: each needs a valid secret.
  await check('forged: an Authorization header of any kind opens no owner route', async () => {
    const started = await program('/api/ownership/pair/start', 'POST', {});
    for (const authorization of ['Bearer made-up', 'bearer x', `Bearer ahs_${'a'.repeat(43)}`]) {
      for (const [path, method, body] of [['/api/ownership/pair/approve', 'POST', { code: started.data.code }], ['/api/ownership/tokens', 'POST', { kind: 'mcp', label: 'forged' }], ['/api/ownership/pair/forget', 'POST', {}],
        ['/api/ownership/operations', 'POST', {}], ['/api/shell', 'POST', { workspace: folder, command: 'x' }], ['/api/chat', 'POST', { agentId: agent.id, workspace: folder, prompt: 'x' }]]) {
        const answer = await program(path, method, body, { authorization });
        assert.equal(answer.status, 401, `${authorization.slice(0, 14)} ${method} ${path}: ${JSON.stringify(answer).slice(0, 140)}`);
      }
    }
    assert.equal((await program(`/api/ownership/pair/${started.data.id}`, 'GET')).data.state, 'waiting', 'it approved its own pairing');
    assert.equal((await bridge.api('/api/ownership/tokens')).data.tokens.length, 0, 'it minted a token');
  });
  await check('forged: a made-up tool token opens no route of the person’s', async () => {
    for (const [header, path, method, body] of [
      ['x-squad-vault-token', '/api/vault/items', 'POST', { name: 'planted', kind: 'note', secret: 'x' }],
      ['x-squad-vault-token', '/api/vault/requests/x/secret', 'POST', { secret: 'x' }],
      ['x-squad-team-token', '/api/team/memory', 'POST', { text: 'planted', memberId: agent.id }],
      ['x-squad-computer-token', '/api/computer-use/install', 'POST', {}],
      ['x-squad-computer-token', '/api/computer-use/grant', 'DELETE', { memberId: agent.id }],
      ['x-squad-computer-token', '/api/computer-use/reset-macos-permission', 'POST', {}],
    ]) assert.equal((await program(path, method, body, { [header]: 'made-up' })).status, 401, `${header} ${method} ${path}`);
    const unowned = await fetch(`${bridge.origin}/api/vault/requests`, { headers: { 'x-squad-vault-token': 'made-up' } });
    assert.notEqual(unowned.status, 200, 'a made-up token stands in for the context id on a read');
  });
  await check('methods: an unusual method is a write', async () => {
    for (const method of ['OPTIONS', 'PROPFIND', 'get-not']) { const response = await fetch(bridge.origin + '/api/memory/settings', { method, headers: { 'x-squad-context': await generation() } }).catch(() => null); assert.ok(!response || response.status >= 400, `${method}: ${response?.status}`); }
  });
  await check('exempt: engine hook forwarders still record runs', async () => {
    const answer = await program('/api/hooks/claude', 'POST', { event: 'SessionStart', sessionId: 's1', cwd: folder });
    assert.notEqual(answer.status, 401, JSON.stringify(answer).slice(0, 160));
  });
  await check('mcp: an MCP token runs work but can’t save permissions, approve or mint tokens', async () => {
    const minted = await bridge.api('/api/ownership/tokens', 'POST', { kind: 'mcp', label: 'Claude Desktop' });
    assert.equal(minted.success, true, minted.error);
    const mcp = { 'x-squad-mcp-token': minted.data.token };
    const run = await program('/api/runs', 'POST', { agentId: agent.id, workspace: folder, prompt: 'Work.' }, mcp);
    assert.equal(run.status, 201, JSON.stringify(run).slice(0, 160));
    for (const [path, method, body] of [
      [`/api/members/${agent.id}/channel-access`, 'PUT', { agent, profile: '' }],
      ['/api/chat/permission', 'POST', { requestId: 'x', decision: 'allow_once' }],
      ['/api/remote/tokens', 'POST', { label: 'x' }],
      ['/api/ownership/tokens', 'POST', { kind: 'mcp', label: 'x' }],
      ['/api/shell', 'POST', { workspace: folder, command: 'x' }],
      ['/api/workflows', 'POST', {}],
      ['/api/agenda/brand-new', 'POST', {}],
    ]) assert.equal((await program(path, method, body, mcp)).status, 401, `${method} ${path}`);
  });
  await check('internal: the bridge’s own calls still pass (what the phone host uses)', async () => {
    assert.equal((await program('/api/system/caller', 'GET')).data.bridge, 'internal');
  });
  await check('computer use: the native key from the daemon grants it; the old key file no longer does', async () => {
    const keyFile = join(bridge.directory, 'squad', 'native-grant-token'), fileKey = randomBytes(32).toString('hex');
    await writeFile(keyFile, fileKey, { mode: 0o600 }); await chmod(keyFile, 0o600);
    assert.equal((await bridge.api('/api/status/snapshot', 'POST', { members: [{ id: agent.id, name: agent.name }] })).success, true);
    const grant = async key => { const response = await fetch(`${bridge.origin}/api/computer-use/grant`, { method: 'POST', headers: { ...await bridge.headers(), 'x-squad-native-grant': key }, body: JSON.stringify({ memberId: agent.id, scope: 'control' }) }); return { status: response.status, ...await response.json() }; };
    assert.equal((await grant(fileKey)).status, 403, 'the file key');
    const granted = await grant(bridge.ownerKeys.native);
    assert.equal(granted.success, true, granted.error);
  });
  // --- (d) A plain browser pairs ---------------------------------------------------
  await check('browser: pairs with a code the owner approves, and then may save', async () => {
    const browser = { origin: bridge.origin };
    const started = await program('/api/ownership/pair/start', 'POST', {}, browser);
    assert.equal(started.status, 201, JSON.stringify(started).slice(0, 160));
    const { id, code } = started.data;
    assert.match(code, /^\d{6}$/); assert.match(id, /^[a-f0-9]{64}$/);
    assert.equal((await program(`/api/ownership/pair/${id}`, 'GET')).data.state, 'waiting');
    assert.equal((await program('/api/ownership/pair/approve', 'POST', { code }, browser)).status, 401, 'a browser can’t approve itself');
    assert.equal((await bridge.api('/api/ownership/pair/approve', 'POST', { code: code === '000000' ? '111111' : '000000' })).status, 404, 'a wrong code');
    assert.equal((await bridge.api('/api/ownership/pair/approve', 'POST', { code })).success, true, 'the owner approves');
    const collected = await fetch(`${bridge.origin}/api/ownership/pair/${id}`, { headers: { 'x-squad-context': await generation() } });
    const cookie = collected.headers.get('set-cookie') || '';
    assert.match(cookie, /^squad_owner=[a-f0-9]{64}; HttpOnly; SameSite=Strict; Path=\/$/);
    assert.equal((await program(`/api/ownership/pair/${id}`, 'GET')).data.state, 'expired', 'the cookie is handed over once');
    const session = cookie.split(';')[0];
    const saved = await program(`/api/members/${agent.id}/channel-access`, 'PUT', { agent, profile: '' }, { ...browser, cookie: session });
    assert.equal(saved.status, 200, JSON.stringify(saved).slice(0, 160));
    assert.equal((await program('/api/shell', 'POST', { workspace: folder, command: 'x' }, { ...browser, cookie: 'squad_owner=' + 'f'.repeat(64) })).status, 401, 'a made-up cookie');
    assert.equal((await bridge.api('/api/ownership/pair/forget', 'POST', {})).success, true);
    assert.equal((await program('/api/shell', 'POST', { workspace: folder, command: 'x' }, { ...browser, cookie: session })).status, 401, 'after forgetting paired browsers');
  });
  await check('browser: the caller endpoint says how this bridge decides', async () => {
    const answer = await program('/api/ownership/caller', 'GET');
    assert.deepEqual([answer.data.kind, answer.data.gate], ['local', 'enforce']);
  });
  console.log(`${failed ? 'FAIL' : 'PASS'} owner gate: ${passed} passed, ${failed} failed. Fixture engines only; no model was called.`);
} catch (error) { console.error(bridge.logs.slice(-3000)); throw error; } finally { await bridge.close(); }
if (failed) process.exit(1);
