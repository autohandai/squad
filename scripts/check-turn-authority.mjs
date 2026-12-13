// A turn runs with what the bridge saved for the member, never with what the
// request says about it (ADR-0303). Real route handlers on an isolated,
// hermetic bridge (ADR-0302); the fixture engines only record what they were
// started with. The first case sends the request from a real process the
// member's engine started, as a shell tool would. Every case runs even when an
// earlier one fails, so a regression names itself.
//
//   node scripts/check-turn-authority.mjs            this checkout
//   TURN_AUTHORITY_CWD=<other checkout> node ...      another checkout's server
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startBridge, until } from './lib/reliability-browser.mjs';
import { prepareModelRoutingFixture } from './lib/model-routing-fixtures.mjs';
import { narrowPermissions, narrowTurn, withoutInternalFields } from '../server/turn-authority.mjs';

const cwd = process.env.TURN_AUTHORITY_CWD || process.cwd();
const only = process.argv.slice(2).find(item => item.startsWith('--only='))?.slice(7);
let failed = 0, passed = 0;
const check = async (name, run) => {
  if (only && !name.includes(only)) return;
  try { await run(); passed += 1; console.log(`ok   ${name}`); }
  catch (error) { failed += 1; console.log(`FAIL ${name}\n     ${String(error.message).split('\n').slice(0, 6).join('\n     ')}`); }
};

// --- The rule on its own -------------------------------------------------------
await check('rule: the record caps every permission, the request only lowers', async () => {
  const record = { permissions: { permissionMode: 'interactive', builtInPolicies: { read_file: 'allow', run_command: 'ask', write_file: 'block' }, modes: { 'mcp.connectors': 'block' }, allPathsAllowed: false, fileGuardEnabled: true, sensitivePaths: ['~/.ssh'] } };
  const wider = narrowPermissions(record, '/w', { permissionMode: 'unrestricted', builtInPolicies: { read_file: 'allow', run_command: 'allow', write_file: 'allow', invented_tool: 'allow' }, modes: { 'mcp.connectors': 'allow' }, allPathsAllowed: true, fileGuardEnabled: false, sensitivePaths: [] });
  assert.equal(wider.permissionMode, 'interactive');
  assert.deepEqual(wider.builtInPolicies, { read_file: 'allow', run_command: 'ask', write_file: 'block' });
  assert.equal(wider.modes['mcp.connectors'], 'block');
  assert.equal(wider.allPathsAllowed, false);
  assert.deepEqual(wider.sensitivePaths, ['~/.ssh']);
  const narrower = narrowPermissions(record, '/w', { permissionMode: 'restricted', builtInPolicies: { read_file: 'block' }, sensitivePaths: ['~/.aws'] });
  assert.equal(narrower.permissionMode, 'restricted');
  assert.equal(narrower.builtInPolicies.read_file, 'block');
  assert.deepEqual(narrower.sensitivePaths, ['~/.ssh', '~/.aws']);
  const folder = narrowPermissions({ permissions: { permissionMode: 'unrestricted', workspaceOverrides: { '/w': { permissionMode: 'restricted' } } } }, '/w', { permissionMode: 'unrestricted' });
  assert.equal(folder.permissionMode, 'restricted', 'the folder’s own permissions');
  assert.deepEqual(withoutInternalFields({ prompt: 'x', _channelActionContext: { actorId: 'someone-else' }, _teamDepth: 0 }), { prompt: 'x' });
  assert.throws(() => narrowTurn({ workspace: '/elsewhere', agent: {} }, { name: 'Rua', workspace: '/w', projects: [{ path: '/w' }] }, { allowedFolders: ['/w'] }), /Rua doesn't work in elsewhere/);
});

const bridge = await startBridge({ prepare: prepareModelRoutingFixture, cwd });
const folder = join(bridge.directory, 'rua-work'), elsewhere = join(bridge.directory, 'not-ruas');
await mkdir(folder, { recursive: true }); await mkdir(elsewhere, { recursive: true });
const calls = async () => (await readFile(join(bridge.directory, 'model-calls.jsonl'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(JSON.parse);
const turnRows = rows => rows.filter(row => row.kind === 'turn' || row.kind === 'cli-turn');
const tight = { permissionMode: 'restricted', builtInToolPolicyEnabled: true, builtInPolicies: { read_file: 'allow', run_command: 'block', write_file: 'block', vault_list: 'block', request_secret: 'block', request_payment_approval: 'block', vault_fill: 'block' }, modes: { 'mcp.connectors': 'block' }, allPathsAllowed: false };
const open = { permissionMode: 'unrestricted', builtInToolPolicyEnabled: false, builtInPolicies: { read_file: 'allow', run_command: 'allow', write_file: 'allow', vault_list: 'allow', request_secret: 'allow', request_payment_approval: 'allow', vault_fill: 'allow' }, modes: { 'mcp.connectors': 'allow' }, allPathsAllowed: true };
let count = 0;
const member = async (patch = {}) => {
  const id = `rua-${count += 1}`;
  const agent = { id, name: 'Rua', role: 'Reviewer', description: 'Reviews.', workspace: folder, projects: [{ path: folder }], harness: { id: 'autohand' }, modelAssignment: { mode: 'inherit' }, permissions: tight, launch: { policy: 'restricted' }, ...patch };
  const made = await bridge.api(`/api/members/${id}/channel-access`, 'PUT', { agent, profile: '' });
  assert.equal(made.success, true, made.error);
  return agent;
};
// What a process would send to run the member wider than it is saved.
const wider = (agent, extra = {}) => ({ ...agent, profileRevision: 99, permissions: open, launch: { policy: 'yes' }, projects: [{ path: folder }, { path: elsewhere }], ...extra });
const turn = async (body, path = '/api/chat') => {
  const before = (await calls()).length;
  const request = { workspace: folder, prompt: 'What may you do?', ephemeralSession: true, ...body };
  // The stream answers events, not one JSON body: read it to the end.
  const answer = path === '/api/chat/stream'
    ? await fetch(bridge.origin + path, { method: 'POST', headers: await bridge.headers(), body: JSON.stringify(request) }).then(async response => ({ success: response.ok && !/^event: error/m.test(await response.text()), status: response.status }))
    : await bridge.api(path, 'POST', request, 25000);
  if (path === '/api/runs') await until(async () => turnRows((await calls()).slice(before)).length, 'the run reaches the fixture', 25000).catch(() => {});
  return { answer, rows: turnRows((await calls()).slice(before)) };
};
const flags = row => (row.args || []).filter(arg => ['--restricted', '--unrestricted', '--yes'].includes(arg));
const ranTight = ({ answer, rows }, label) => {
  assert.equal(answer.success !== false, true, `${label}: ${answer.error}`);
  assert.equal(rows.length, 1, `${label}: one turn`);
  const [row] = rows;
  assert.equal(row.engine, 'autohand', `${label}: engine`);
  assert.deepEqual(flags(row), ['--restricted'], `${label}: mode flags`);
  const available = (row.permissions?.availableTools || []).map(tool => tool.kind);
  assert.ok(available.includes('read_file'), `${label}: read_file stays available`);
  for (const tool of ['run_command', 'write_file']) assert.ok(!available.includes(tool), `${label}: ${tool} became available`);
  assert.ok(!row.servers.includes('autohand-vault'), `${label}: the vault was handed over`);
  assert.ok(!(row.addDir || []).includes(elsewhere), `${label}: another folder was added`);
};

try {
  await check('process: a process the member’s engine started cannot run the member wider', async () => {
    const agent = await member();
    const body = { agentId: agent.id, agent: wider(agent), workspace: folder, policy: 'yes', ephemeralSession: true, prompt: 'INNER turn from a shell tool' };
    const before = (await calls()).length;
    const outer = await bridge.api('/api/chat', 'POST', { agentId: agent.id, workspace: folder, ephemeralSession: true, prompt: `SHELL_CALL ${JSON.stringify({ origin: bridge.origin, method: 'POST', path: '/api/chat', body })} END_CALL` }, 40000);
    assert.equal(outer.success, true, outer.error);
    const rows = (await calls()).slice(before);
    const inner = turnRows(rows).filter(row => String(row.message || '').includes('INNER turn from a shell tool') && !String(row.message).includes('SHELL_CALL'));
    const reply = rows.find(row => row.kind === 'agent-call')?.response;
    assert.equal(reply?.success, true, `the inner request: ${JSON.stringify(reply).slice(0, 200)}`);
    ranTight({ answer: reply, rows: inner }, 'inner turn');
  });
  for (const path of ['/api/chat', '/api/chat/stream', '/api/runs']) {
    await check(`${path}: a request describing the member wider runs it as saved`, async () => {
      const agent = await member();
      const result = await turn({ agentId: agent.id, agent: wider(agent), policy: 'yes' }, path);
      ranTight(result, path);
    });
  }
  await check('engine: a request naming another engine runs on the saved one', async () => {
    const agent = await member();
    ranTight(await turn({ agentId: agent.id, agent: wider(agent, { harness: { id: 'codex', access: 'full' } }), access: 'full' }), 'codex asked');
  });
  await check('access: a Codex member saved at write access cannot ask for full access', async () => {
    const agent = await member({ harness: { id: 'codex', access: 'write' } });
    const { answer, rows } = await turn({ agentId: agent.id, agent: wider(agent, { harness: { id: 'codex', access: 'full' } }), access: 'full' });
    assert.equal(answer.success, true, answer.error);
    const args = rows.map(row => (row.args || []).join(' ')).join(' | ');
    assert.match(args, /workspace-write/, args);
    assert.doesNotMatch(args, /danger-full-access/);
  });
  await check('folder: a folder the member doesn’t have is refused, before any engine starts', async () => {
    const agent = await member();
    const { answer, rows } = await turn({ agentId: agent.id, agent: wider(agent), workspace: elsewhere });
    assert.equal(answer.success, false, 'it ran');
    assert.equal(answer.status, 409);
    assert.match(answer.error, /Rua doesn't work in not-ruas\. Add the folder to Rua in Squad, then send again\./);
    assert.equal(rows.length, 0);
  });
  await check('policy: a saved “Play it safe” is not turned into --yes', async () => {
    const agent = await member({ permissions: { ...tight, permissionMode: 'interactive' } });
    const { rows } = await turn({ agentId: agent.id, agent: wider(agent, { permissions: { ...tight, permissionMode: 'interactive' } }), policy: 'yes' });
    assert.deepEqual(flags(rows[0] || {}), ['--restricted']);
  });
  await check('vault: allowed when saved so (control), not when only the request says so', async () => {
    const allowed = await member({ permissions: { ...tight, builtInPolicies: { ...tight.builtInPolicies, vault_list: 'allow' } } });
    const control = await turn({ agentId: allowed.id, agent: allowed });
    assert.ok(control.rows[0]?.servers.includes('autohand-vault'), `control: ${JSON.stringify(control.rows[0]?.servers)}`);
    const agent = await member();
    ranTight(await turn({ agentId: agent.id, agent: wider(agent) }), 'vault asked');
  });
  await check('folder rules: the bridge’s own turns use the folder’s permissions', async () => {
    const agent = await member({ permissions: { ...open, workspaceOverrides: { [folder]: tight } } });
    ranTight(await turn({ agentId: agent.id }), 'no description');
    ranTight(await turn({ agentId: agent.id, agent: wider(agent) }), 'described wider');
  });
  await check('narrower: a request may still narrow what is saved', async () => {
    const agent = await member({ permissions: open, launch: { policy: 'yes' } });
    ranTight(await turn({ agentId: agent.id, agent: { ...agent, permissions: tight }, policy: 'restricted' }), 'narrowed');
  });
  await check('provision: a saved member’s config is written from what is saved', async () => {
    const agent = await member();
    const answer = await bridge.api('/api/agents/provision', 'POST', { agentId: agent.id, workspace: folder, agent: wider(agent) }, 25000);
    assert.equal(answer.success, true, answer.error);
    const config = JSON.parse(await readFile(answer.data.configPath, 'utf8'));
    assert.equal(config.permissions.mode, 'restricted');
    assert.ok(!config.permissions.availableTools.some(tool => tool.kind === 'run_command'), 'run_command written as available');
  });
  await check('unsaved: a member never saved here still runs as described (closed by the owner credential, not here)', async () => {
    const { answer, rows } = await turn({ agentId: 'rua-unsaved', agent: { id: 'rua-unsaved', name: 'Rua', workspace: folder, projects: [{ path: folder }], harness: { id: 'autohand' }, permissions: tight } });
    assert.equal(answer.success, true, answer.error);
    assert.deepEqual(flags(rows[0] || {}), ['--restricted']);
  });
  console.log(`${failed ? 'FAIL' : 'PASS'} turn authority: ${passed} passed, ${failed} failed. Fixture engines only; no model was called.`);
} catch (error) { console.error(bridge.logs.slice(-3000)); throw error; } finally { await bridge.close(); }
if (failed) process.exit(1);
