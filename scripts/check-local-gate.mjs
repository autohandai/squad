// Who may change things through Squad's local API (ADR-0305). Real broker and
// worker on an isolated, hermetic bridge (ADR-0302); fixture engines only.
// Every case runs even when an earlier one fails, so a regression names itself.
//
//   node scripts/check-local-gate.mjs            this checkout
//   LOCAL_GATE_CWD=<other checkout> node ...      another checkout's server
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { startBridge } from './lib/reliability-browser.mjs';
import { prepareModelRoutingFixture } from './lib/model-routing-fixtures.mjs';

const cwd = process.env.LOCAL_GATE_CWD || process.cwd();
const only = process.argv.slice(2).find(item => item.startsWith('--only='))?.slice(7);
let failed = 0, passed = 0;
const check = async (name, run) => {
  if (only && !name.includes(only)) return;
  try { await run(); passed += 1; console.log(`ok   ${name}`); }
  catch (error) { failed += 1; console.log(`FAIL ${name}\n     ${String(error.message).split('\n').slice(0, 6).join('\n     ')}`); }
};

const bridge = await startBridge({ prepare: prepareModelRoutingFixture, cwd });
const port = Number(new URL(bridge.origin).port);
// A raw request, so Host and Origin are exactly what a browser or a script sends.
const raw = (path, { method = 'GET', headers = {}, body } = {}) => new Promise((done, reject) => {
  const sent = request({ host: '127.0.0.1', port, path, method, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers } }, response => {
    let text = ''; response.on('data', chunk => { text += chunk; });
    response.on('end', () => { let data = {}; try { data = JSON.parse(text); } catch { data = { text }; } done({ status: response.statusCode, ...data }); });
  });
  sent.on('error', reject);
  sent.end(body === undefined ? undefined : JSON.stringify(body));
});
const context = async () => (await raw('/api/ownership/context')).data.generation;

try {
  // --- (a) Host and Origin --------------------------------------------------------
  await check('host: a page that rebinds its own name to 127.0.0.1 is refused', async () => {
    const generation = await context();
    for (const host of [`attacker.example:${port}`, 'attacker.example', `127.0.0.1.attacker.example:${port}`]) {
      const answer = await raw('/api/channels', { headers: { host, 'x-squad-context': generation } });
      assert.equal(answer.status, 403, `${host}: ${JSON.stringify(answer).slice(0, 160)}`);
      assert.equal(answer.code, 'host_denied', host);
    }
    const page = await raw('/', { headers: { host: `attacker.example:${port}` } });
    assert.equal(page.status, 403, 'the app page itself');
  });
  await check('host: a made-up bearer doesn’t excuse another name outside the served routes', async () => {
    for (const path of ['/', '/api/channels', '/api/ownership/context']) {
      const answer = await raw(path, { headers: { host: `attacker.example:${port}`, authorization: 'Bearer made-up' } });
      assert.equal(answer.code, 'host_denied', `${path}: ${JSON.stringify(answer).slice(0, 160)}`);
    }
  });
  await check('host: the bridge’s own names still work', async () => {
    const generation = await context();
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]) {
      const answer = await raw('/api/channels', { headers: { host, 'x-squad-context': generation } });
      assert.equal(answer.status, 200, `${host}: ${JSON.stringify(answer).slice(0, 160)}`);
    }
  });
  await check('origin: another site’s Origin is refused, the bridge’s own accepted', async () => {
    const generation = await context();
    assert.equal((await raw('/api/channels', { headers: { origin: 'http://attacker.example', 'x-squad-context': generation } })).code, 'origin_denied');
    assert.equal((await raw('/api/channels', { headers: { origin: `http://localhost:${port}`, 'x-squad-context': generation } })).status, 200);
  });
  await check('host: a served token’s request from another computer is not a host refusal', async () => {
    const answer = await raw('/api/runtime', { headers: { host: `squad-mac.local:${port}`, authorization: 'Bearer ahs_not-a-real-token' } });
    assert.notEqual(answer.code, 'host_denied', JSON.stringify(answer).slice(0, 160));
  });
  await check('host: another computer reaching this one by its LAN address with a served token gets through', async () => {
    const minted = await raw('/api/remote/tokens', { method: 'POST', headers: { 'x-squad-context': await context() }, body: { label: 'Office Mac' } });
    assert.equal(minted.status, 201, JSON.stringify(minted).slice(0, 160));
    for (const host of [`192.168.1.20:${port}`, `squad-mac.local:${port}`]) {
      const answer = await raw('/api/runtime', { headers: { host, authorization: `Bearer ${minted.data.token}` } });
      assert.equal(answer.status, 200, `${host}: ${JSON.stringify(answer).slice(0, 160)}`);
    }
    const without = await raw('/api/runtime', { headers: { host: `192.168.1.20:${port}` } });
    assert.equal(without.code, 'host_denied', 'the same address without a token');
  });

  // --- (b) Scoped tokens ------------------------------------------------------------
  const kind = async headers => (await raw('/api/ownership/caller', { headers: { 'x-squad-context': await context(), ...headers } })).data?.kind;
  await check('tokens: a caller with only the context id is local, and can’t claim to be the bridge', async () => {
    assert.equal(await kind({}), 'local');
    assert.equal(await kind({ 'x-squad-internal': 'a'.repeat(64) }), 'local');
    assert.equal(await kind({ 'x-squad-caller-kind': 'internal' }), 'local');
  });
  await check('tokens: the bridge’s own calls reach the broker as itself (the phone host’s and profile sync’s path)', async () => {
    const seen = await raw('/api/system/caller', { headers: { 'x-squad-context': await context(), 'x-squad-caller-kind': 'internal' } });
    assert.equal(seen.status, 200, JSON.stringify(seen).slice(0, 200));
    assert.equal(seen.data.kind, 'local', 'a forged kind header is replaced by the broker');
    assert.equal(seen.data.bridge, 'internal');
  });
  await check('tokens: an MCP token is shown once, stored hashed, recognised, and revoked', async () => {
    const generation = await context();
    const minted = await raw('/api/ownership/tokens', { method: 'POST', headers: { 'x-squad-context': generation }, body: { kind: 'mcp', label: 'Claude Desktop' } });
    assert.equal(minted.status, 201, JSON.stringify(minted).slice(0, 200));
    const { id, token } = minted.data;
    assert.match(token, /^ahm_[A-Za-z0-9_-]{43}$/);
    const listed = await raw('/api/ownership/tokens', { headers: { 'x-squad-context': generation } });
    assert.deepEqual(listed.data.tokens.map(row => Object.keys(row).sort().join()), ['createdAt,id,kind,label,scope']);
    const file = await readFile(join(bridge.directory, 'squad', 'ownership-tokens.json'), 'utf8');
    assert.ok(!file.includes(token) && !file.includes(token.slice(4)), 'the clear token is on disk');
    assert.equal(await kind({ 'x-squad-mcp-token': token }), 'mcp');
    assert.equal(await kind({ 'x-squad-mcp-token': `${token.slice(0, -2)}xx` }), 'local');
    assert.equal((await raw(`/api/ownership/tokens/${id}`, { method: 'DELETE', headers: { 'x-squad-context': generation } })).data.removed, true);
    assert.equal(await kind({ 'x-squad-mcp-token': token }), 'local', 'after revoking');
  });
  await check('tokens: `squad mcp` sends the token from its client’s config', async () => {
    const seen = [];
    const stub = createServer((req, res) => {
      seen.push({ path: req.url, token: req.headers['x-squad-mcp-token'] || '' });
      const data = req.url.startsWith('/api/ownership/context') ? { state: 'ready', actor: { id: 'a', issuer: 'https://id.example' }, owner: { id: 'o', kind: 'user' }, generation: 'g', storageKey: 'k' } : { members: [], agentChannelAccess: {}, channels: [] };
      res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ success: true, data }));
    });
    await new Promise(done => stub.listen(0, '127.0.0.1', done));
    try {
      const child = spawn(process.execPath, [join(cwd, 'server/control-plane/mcp-server.mjs'), '--bridge', `http://127.0.0.1:${stub.address().port}`], { env: { PATH: process.env.PATH, AUTOHAND_SQUAD_MCP_TOKEN: 'ahm_fixture-token' }, stdio: ['pipe', 'pipe', 'ignore'] });
      let out = '';
      child.stdout.on('data', chunk => { out += chunk; });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_members', arguments: {} } })}\n`);
      const started = Date.now();
      while (!out.includes('"id":1') && Date.now() - started < 10000) await new Promise(done => setTimeout(done, 50));
      child.kill();
      assert.ok(seen.length > 0, `the MCP server reached the bridge: ${out.slice(0, 200)}`);
      assert.ok(seen.every(row => row.token === 'ahm_fixture-token'), JSON.stringify(seen));
    } finally { stub.close(); }
  });
  await check('context: a made-up tool token doesn’t stand in for the context id', async () => {
    for (const [header, path] of [['x-squad-vault-token', '/api/vault/requests'], ['x-squad-team-token', '/api/team/memory'], ['x-squad-computer-token', '/api/computer-use/status']]) {
      const answer = await raw(path, { headers: { [header]: 'made-up' } });
      assert.equal(answer.code, 'context_changed', `${header} ${path}: ${JSON.stringify(answer).slice(0, 160)}`);
    }
  });
  console.log(`${failed ? 'FAIL' : 'PASS'} local gate: ${passed} passed, ${failed} failed. Fixture engines only; no model was called.`);
} catch (error) { console.error(bridge.logs.slice(-3000)); throw error; } finally { await bridge.close(); }
if (failed) process.exit(1);
