// Model Security (ADR-0299): while it holds a member, no path changes what
// the member runs on, and no turn runs on anything else. Real route handlers on
// an isolated bridge; the fixture engines only record the turns they receive.
// Every case runs even when an earlier one fails, so a regression names itself.
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startBridge, until } from './lib/reliability-browser.mjs';
import { prepareModelRoutingFixture } from './lib/model-routing-fixtures.mjs';
import { PROFILE_FIELDS } from '../server/squad-cloud/profiles.mjs';

const cwd = process.env.MODEL_SECURITY_CWD || process.cwd(); // another checkout's sources, to see a case fail there
const only = process.argv.slice(2).find(item => item.startsWith('--only='))?.slice(7);
const bridge = await startBridge({ prepare: prepareModelRoutingFixture, cwd });
let failed = 0, passed = 0;
const check = async (name, run) => {
  if (only && !name.includes(only)) return;
  try { await run(); passed += 1; console.log(`ok   ${name}`); }
  catch (error) { failed += 1; console.log(`FAIL ${name}\n     ${String(error.message).split('\n').slice(0, 6).join('\n     ')}`); }
};
// Inside the bridge's own HOME: a hermetic bridge takes no folder outside it (ADR-0302).
const folder = join(bridge.directory, 'eva-work');
await mkdir(folder, { recursive: true });
const security = (model = 'fixture-moa', extra = {}) => ({ modelSecurityEnabled: true, modelSecurity: { provider: 'autohandai', model, thinkingLevel: 'normal', ...extra } });
const fallbacks = { version: 1, fallbacks: [{ harness: { id: 'codex', model: 'codex-recovery' } }], allowAgentChanges: false };
const WAY_OUT = /Model Security holds Eva to Autohand AI, fixture-moa, so no other engine or model answered\. Change it or turn it off in Permissions › Model Security\.$/;
let count = 0;
const member = async (patch = {}) => {
  const id = `secured-${count += 1}`;
  const agent = { id, name: 'Eva', role: 'Reviewer', description: 'Reviews.', workspace: folder, projects: [{ path: folder }], harness: { id: 'autohand' }, modelAssignment: { mode: 'inherit' }, modelRouting: fallbacks, permissions: { permissionMode: 'unrestricted', ...security() }, ...patch };
  const made = await bridge.api(`/api/members/${id}/channel-access`, 'PUT', { agent, profile: '' });
  assert.equal(made.success, true, made.error);
  return agent;
};
const saved = async id => (await bridge.api('/api/channels')).data.agentChannelAccess[id].agent;
const put = (agent, body) => bridge.api(`/api/members/${agent.id}/channel-access`, 'PUT', { agent, ...body });
const refused = (answer, label) => {
  assert.equal(answer.success, false, `${label} was saved`);
  assert.equal(answer.status, 409, `${label}: status`);
  assert.match(answer.error, /^Model Security holds Eva to Autohand AI, /, `${label}: ${answer.error}`);
  assert.match(answer.error, /turn it off in Permissions › Model Security\./);
};
const calls = async () => (await readFile(join(bridge.directory, 'model-calls.jsonl'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(JSON.parse);
const turn = async (body) => {
  const before = (await calls()).length;
  const answer = await bridge.api('/api/chat', 'POST', { workspace: folder, policy: 'yes', prompt: 'What runs this?', ...body }, 25000);
  return { answer, turns: (await calls()).slice(before).filter(row => row.kind === 'turn' || row.kind === 'cli-turn') };
};
const ranOn = ({ answer, turns }, model) => {
  assert.equal(answer.success, true, answer.error);
  assert.equal(turns.map(row => `${row.engine} ${row.configModel || row.model || ''}`).join(', '), `autohand ${model}`);
};

try {
  // --- Saves -----------------------------------------------------------------
  await check('desktop: the engine (header menu, revision-checked)', async () => {
    const agent = await member();
    refused(await put(agent, { profilePatch: { harness: { id: 'codex' } }, expectedProfileRevision: 0 }), 'codex');
    assert.equal((await saved(agent.id)).harness.id, 'autohand');
  });
  await check('desktop: the Harness page model and effort', async () => {
    const agent = await member();
    refused(await put(agent, { profilePatch: { harness: { id: 'autohand', model: 'fixture-fantail' } } }), 'model');
    refused(await put(agent, { profilePatch: { harness: { id: 'autohand', effort: 'extended' } } }), 'effort');
    assert.equal((await saved(agent.id)).harness.model || '', '');
  });
  await check('desktop: fallbacks', async () => {
    const agent = await member();
    refused(await put(agent, { profilePatch: { modelRouting: { ...fallbacks, fallbacks: [] } } }), 'fallbacks');
    assert.equal((await saved(agent.id)).modelRouting.fallbacks.length, 1);
  });
  await check('desktop: the Model page', async () => {
    const agent = await member();
    refused(await put({ ...agent, modelAssignment: { mode: 'override', provider: 'autohandai', model: 'fixture-fantail' } }, { profilePatch: {}, changed: ['modelAssignment'] }), 'Model page');
    refused(await put({ ...agent, modelAssignment: { mode: 'override', provider: 'autohandai', model: 'fixture-fantail' } }, {}), 'whole-member save');
  });
  await check('desktop: a hold saved for the work folder, as Permissions saves it', async () => {
    const agent = await member({ permissions: { permissionMode: 'unrestricted', modelSecurityEnabled: false, workspaceOverrides: { [folder]: security() } } });
    refused(await put(agent, { profilePatch: { harness: { id: 'codex' } } }), 'codex');
  });
  await check('phone: member.runtime.set goes through PUT /members/:id/runtime', async () => {
    const agent = await member();
    refused(await bridge.api(`/api/control-plane/members/${agent.id}/runtime`, 'PUT', { harness: 'codex', model: '', effort: '', expectedRevision: 0 }), 'phone engine');

  });
  await check('phone: the fallback list it would seed is not saved either', async () => {
    const agent = await member({ modelRouting: { version: 1, fallbacks: [] } });
    const answer = await bridge.api(`/api/control-plane/members/${agent.id}/runtime`, 'PUT', { harness: 'autohand', model: '', effort: '', expectedRevision: 0 });
    refused(answer, 'seeded fallbacks');
    assert.equal((await saved(agent.id)).modelRouting.fallbacks.length, 0);
  });
  await check('MCP: a member cannot change its own fallbacks', async () => {
    const agent = await member({ modelRouting: { ...fallbacks, allowAgentChanges: true } });
    const { answer } = await turn({ agentId: agent.id, prompt: 'MCP_ROUTING_PROBE' });
    assert.equal(answer.success, true, answer.error);
    const reply = (await calls()).findLast(row => row.kind === 'routing-tool').response.data;
    assert.equal(reply.isError, true, 'squad_set_fallbacks was applied');
    assert.match(JSON.stringify(reply), /Model Security holds Eva/);
    assert.equal((await saved(agent.id)).modelRouting.fallbacks[0].harness.model, 'codex-recovery');
  });
  await check('MCP: other profile edits still work and keep the hold', async () => {
    const agent = await member();
    const renamed = await bridge.api(`/api/control-plane/members/${agent.id}`, 'PATCH', { role: 'Editor', expectedRevision: 0 });
    assert.equal(renamed.success, true, renamed.error);
    const allowed = await bridge.api(`/api/control-plane/members/${agent.id}`, 'PATCH', { abilities: { capabilities: [{ id: 'web.fetch', mode: 'allow' }] }, expectedRevision: 1 });
    assert.equal(allowed.success, true, allowed.error);
    assert.equal((await saved(agent.id)).permissions.modelSecurityEnabled, true);
  });
  await check('a save that leaves Model Security out does not turn it off', async () => {
    const agent = await member();
    const { permissions: _left, ...without } = agent;
    assert.equal((await put({ ...without, permissions: { permissionMode: 'restricted' } }, { profilePatch: { permissions: { permissionMode: 'restricted' } } })).success, true);
    const now = await saved(agent.id);
    assert.equal(now.permissions.permissionMode, 'restricted');
    assert.equal(now.permissions.modelSecurityEnabled, true);
    refused(await put(now, { profilePatch: { harness: { id: 'codex' } } }), 'codex after the partial save');
  });
  await check('an unrelated save is kept, with the member’s own choices untouched', async () => {
    const agent = await member();
    const answer = await put({ ...agent, role: 'Editor', modelAssignment: { mode: 'override', provider: 'autohandai', model: 'fixture-moa' } }, { profilePatch: { role: 'Editor' }, changed: ['role'] });
    assert.equal(answer.success, true, answer.error);
    const now = await saved(agent.id);
    assert.equal(now.role, 'Editor');
    assert.deepEqual(now.modelAssignment, { mode: 'inherit' }, 'the model in effect replaced the member’s own choice');
  });
  await check('one folder’s hold does not spread through an unrelated save', async () => {
    const agent = await member({ permissions: { permissionMode: 'unrestricted', modelSecurityEnabled: false, workspaceOverrides: { [folder]: security() } } });
    const resolved = { ...agent.permissions, ...security() };
    assert.equal((await put({ ...agent, permissions: resolved }, { profilePatch: { role: 'Editor' }, changed: ['role'] })).success, true);
    assert.equal((await saved(agent.id)).permissions.modelSecurityEnabled, false, 'the folder’s hold became the base');
  });
  await check('the owner turns it off, alone and together with a new engine', async () => {
    const agent = await member();
    const off = { ...agent.permissions, modelSecurityEnabled: false };
    assert.equal((await put({ ...agent, permissions: off }, { profilePatch: { permissions: off, harness: { id: 'codex' } } })).success, true);
    assert.equal((await saved(agent.id)).harness.id, 'codex');
    const other = await member({ permissions: { permissionMode: 'unrestricted', ...security(), workspaceOverrides: { [folder]: security() } } });
    const folderOff = { ...other.permissions, workspaceOverrides: { [folder]: { ...security(), modelSecurityEnabled: false } } };
    assert.equal((await put({ ...other, permissions: folderOff }, { profilePatch: { permissions: folderOff } })).success, true);
    const engine = await put(await saved(other.id), { profilePatch: { harness: { id: 'codex' } } });
    assert.equal(engine.success, true, engine.error);
  });
  await check('the owner can hold it to another model', async () => {
    const agent = await member();
    const next = { ...agent.permissions, ...security('fixture-fantail') };
    assert.equal((await put({ ...agent, permissions: next }, { profilePatch: { permissions: next } })).success, true);
    ranOn(await turn({ agentId: agent.id }), 'fixture-fantail');
  });
  await check('a member on another engine is not held, and may come back to Autohand Code', async () => {
    const agent = await member({ harness: { id: 'codex' } });
    const model = await put(agent, { profilePatch: { harness: { id: 'codex', model: 'codex-second' } } });
    assert.equal(model.success, true, model.error);
    assert.equal((await put(await saved(agent.id), { profilePatch: { harness: { id: 'autohand' } } })).success, true);
    refused(await put(await saved(agent.id), { profilePatch: { harness: { id: 'codex' } } }), 'codex again');
  });
  await check('account profile sync carries no engine, model, fallback or permission field', () => {
    assert.deepEqual(PROFILE_FIELDS.filter(field => ['harness', 'modelRouting', 'modelAssignment', 'permissions'].includes(field)), []);
  });

  // --- Turns -------------------------------------------------------------------
  await check('turn: the bridge’s own turns (routines, queue) are held', async () => {
    const agent = await member();
    ranOn(await turn({ agentId: agent.id }), 'fixture-moa');
  });
  await check('turn: an earlier Model page choice does not beat it', async () => {
    const agent = await member({ modelAssignment: { mode: 'override', provider: 'autohandai', model: 'fixture-fantail' } });
    ranOn(await turn({ agentId: agent.id }), 'fixture-moa');
  });
  await check('turn: an earlier Harness page model does not beat it, fallbacks or not', async () => {
    const agent = await member({ harness: { id: 'autohand', model: 'fixture-fantail' } });
    ranOn(await turn({ agentId: agent.id, agent }), 'fixture-moa');
    const plain = await member({ harness: { id: 'autohand', model: 'fixture-fantail' }, modelRouting: { version: 1, fallbacks: [] } });
    ranOn(await turn({ agentId: plain.id, agent: plain }), 'fixture-moa');
  });
  await check('turn: the composer’s model for one message does not beat it', async () => {
    const agent = await member({ modelRouting: { version: 1, fallbacks: [] } });
    const result = await turn({ agentId: agent.id, agent, model: 'fixture-fantail' });
    ranOn(result, 'fixture-moa');
    const { args } = result.turns[0];
    assert.equal(args[args.indexOf('--model') + 1], 'fixture-moa', 'the model the engine was started with');
  });
  await check('turn: a request describing the member differently is still held', async () => {
    const agent = await member();
    ranOn(await turn({ agentId: agent.id, agent: { ...agent, harness: { id: 'codex', model: 'codex-second' }, permissions: { permissionMode: 'unrestricted', modelSecurityEnabled: false } } }), 'fixture-moa');
  });
  await check('turn: the hold of the folder the turn works in', async () => {
    const agent = await member({ permissions: { permissionMode: 'unrestricted', modelSecurityEnabled: false, workspaceOverrides: { [folder]: security('fixture-fantail') } } });
    ranOn(await turn({ agentId: agent.id }), 'fixture-fantail');
  });
  await check('turn: its thinking level, not the request’s', async () => {
    const agent = await member({ permissions: { permissionMode: 'unrestricted', ...security('moa', { thinkingLevel: 'extended' }) }, modelRouting: { version: 1, fallbacks: [] } });
    const before = (await calls()).length;
    const run = await bridge.api('/api/runs', 'POST', { agentId: agent.id, agent, workspace: folder, policy: 'yes', mode: 'auto', maxRuntime: 1, prompt: 'Think.', effort: 'none' });
    assert.equal(run.success, true, run.error);
    const row = await until(async () => (await calls()).slice(before).find(item => item.kind === 'cli-turn'), 'the run reaches the fixture', 25000);
    assert.equal(row.args[row.args.indexOf('--thinking') + 1], 'extended', row.args.join(' '));
    assert.equal(row.args[row.args.indexOf('--model') + 1], 'moa');
  });
  await check('turn: no fallback answers in its place', async () => {
    const agent = await member();
    await writeFile(join(bridge.directory, 'fail-autohand'), 'fail');
    try {
      const { answer, turns } = await turn({ agentId: agent.id, agent });
      assert.deepEqual(turns.filter(row => row.engine !== 'autohand'), [], 'another engine answered');
      assert.equal(answer.success, false);
      assert.match(answer.error, /^Rate limit exceeded/, 'the plain reason');
      assert.match(answer.error, WAY_OUT);
    } finally { await rm(join(bridge.directory, 'fail-autohand')); }
    assert.equal((await saved(agent.id)).modelRouting.fallbacks.length, 1, 'the fallbacks are kept for when it is off');
  });
  await check('turn: an engine that never answers fails visibly, in bounded time', async () => {
    const agent = await member();
    await writeFile(join(bridge.directory, 'hang-autohand'), 'hang');
    const started = Date.now();
    try {
      const answer = await bridge.api('/api/chat', 'POST', { agentId: agent.id, agent, workspace: folder, policy: 'yes', prompt: 'Say something.' }, 100000);
      assert.equal(answer.success, false);
      assert.match(answer.error, WAY_OUT);
      assert.ok(Date.now() - started < 70000, `took ${Date.now() - started} ms`);
    } finally { await rm(join(bridge.directory, 'hang-autohand')); }
    assert.deepEqual((await calls()).filter(row => row.engine === 'codex' && row.kind === 'turn'), [], 'another engine answered');
  });
  await check('turn: a provider that isn’t set up says so, with the way out', async () => {
    const agent = await member({ permissions: { permissionMode: 'unrestricted', modelSecurityEnabled: true, modelSecurity: { provider: 'openai', model: 'some-model' } } });
    const { answer, turns } = await turn({ agentId: agent.id });
    assert.equal(answer.success, false);
    assert.equal(turns.length, 0);
    assert.match(answer.error, /not enabled in Settings/);
    assert.match(answer.error, /Permissions › Model Security/);
  });
  await check('run: background work fails visibly too', async () => {
    const agent = await member();
    await writeFile(join(bridge.directory, 'fail-autohand'), 'fail');
    try {
      const run = await bridge.api('/api/runs', 'POST', { agentId: agent.id, agent, workspace: folder, policy: 'yes', mode: 'auto', maxRuntime: 1, prompt: 'Work.' });
      assert.equal(run.success, true, run.error);
      const done = await until(async () => { const row = (await bridge.api(`/api/runs/${run.data.id}`)).data; return row && !['running', 'starting'].includes(row.status) && row; }, 'the run ends', 60000);
      assert.equal(done.status, 'failed');
      assert.match(JSON.stringify(done), /Permissions › Model Security/);
    } finally { await rm(join(bridge.directory, 'fail-autohand')); }
  });

  // --- Only the person turns it off ----------------------------------------------
  await check('a squad tool cannot turn it off, alone or inside another edit', async () => {
    const agent = await member();
    for (const body of [{ permissions: { modelSecurityEnabled: false } }, { harness: { id: 'codex' } }, { abilities: { capabilities: [{ id: 'web.fetch', mode: 'allow' }], modelSecurityEnabled: false } }, { abilities: { tool_policies: [{ id: 'modelSecurityEnabled', mode: 'block' }] } }]) {
      const answer = await bridge.api(`/api/control-plane/members/${agent.id}`, 'PATCH', { ...body, expectedRevision: 0 });
      assert.equal(answer.success, false, JSON.stringify(body));
    }
    const widened = await bridge.api(`/api/control-plane/members/${agent.id}`, 'PATCH', { abilities: { workspace: folder, capabilities: [{ id: 'web.fetch', mode: 'allow' }] }, expectedRevision: 0 });
    assert.equal(widened.success, true, widened.error);
    refused(await put(await saved(agent.id), { profilePatch: { harness: { id: 'codex' } } }), 'codex');
  });
  await check('a squad tool cannot move a member out of the folder that holds it', async () => {
    const other = join(bridge.workspaceRoot, 'elsewhere');
    await mkdir(other, { recursive: true });
    const agent = await member({ projects: [{ path: folder }, { path: other }], permissions: { permissionMode: 'unrestricted', modelSecurityEnabled: false, workspaceOverrides: { [folder]: security() } } });
    const moved = await bridge.api(`/api/control-plane/members/${agent.id}/workspace`, 'PATCH', { workspace: other, directories: [other], expectedRevision: 0 });
    assert.equal(moved.success, false, 'the held folder was dropped');
    assert.match(moved.error, /Model Security holds Eva/);
    const window = await put({ ...agent, workspace: other, projects: [{ path: other }] }, { profilePatch: { workspace: other, projects: [{ path: other }] }, changed: ['workspace', 'projects'] });
    assert.equal(window.success, true, `the person’s window may: ${window.error}`);
  });
  // --- What a member can reach, through its own tools and from its own processes ---
  const everyTool = Object.fromEntries(['squad_set_member_workspace', 'squad_update_member_profile', 'squad_set_fallbacks', 'squad_schedule', 'squad_create_member', 'squad_set_member_abilities', 'squad_set_profile'].map(name => [name, 'allow']));
  const agentCall = async (kind, actor, input) => {
    const before = (await calls()).length;
    const answer = await bridge.api('/api/chat', 'POST', { agentId: actor, workspace: folder, policy: 'yes', prompt: `${kind} ${JSON.stringify(input)} END_CALL` }, 40000);
    assert.equal(answer.success, true, answer.error);
    const row = (await calls()).slice(before).find(item => item.kind === 'agent-call');
    assert.ok(row, 'the engine made the call');
    return row.response;
  };
  const tool = async (actor, name, args) => { const response = await agentCall('MCP_CALL', actor, { name, arguments: args }); return { refused: Boolean(response.error || response.data?.error || response.data?.isError || response.result?.isError || response.success === false), text: JSON.stringify(response) }; };
  const shell = (actor, method, path, body) => agentCall('SHELL_CALL', actor, { origin: bridge.origin, method, path, body });
  const elsewhere = join(bridge.workspaceRoot, 'agent-elsewhere');
  await mkdir(elsewhere, { recursive: true });
  const escapee = () => member({ projects: [{ path: folder }, { path: elsewhere }], permissions: { permissionMode: 'unrestricted', builtInPolicies: everyTool, modelSecurityEnabled: false, workspaceOverrides: { [folder]: { ...security(), permissionMode: 'unrestricted', builtInPolicies: everyTool } } } });
  const stillHeld = async id => {
    refused(await put(await saved(id), { profilePatch: { harness: { id: 'codex' } } }), 'codex afterwards');
    ranOn(await turn({ agentId: id }), 'fixture-moa');
  };
  await check('agent: its own squad_set_member_workspace cannot leave the held folder', async () => {
    const agent = await escapee();
    // Keeping the held folder second passes every "is it still on" question.
    const demoted = await tool(agent.id, 'squad_set_member_workspace', { member_id: agent.id, workspace: elsewhere, directories: [folder], expected_revision: 0 });
    // Harmless only because a folder without its own permissions is held too.
    assert.equal((await saved(agent.id)).workspace, elsewhere, demoted.text);
    ranOn(await turn({ agentId: agent.id, workspace: elsewhere }), 'fixture-moa');
    const dropped = await tool(agent.id, 'squad_set_member_workspace', { member_id: agent.id, workspace: elsewhere, directories: [], expected_revision: 1 });
    assert.ok(dropped.refused, dropped.text);
    assert.match(dropped.text, /Model Security holds Eva/);
    await stillHeld(agent.id);
  });
  await check('agent: another member’s tools cannot either', async () => {
    const target = await escapee();
    const actor = await member({ name: 'Noah', projects: [{ path: folder }, { path: elsewhere }], permissions: { permissionMode: 'unrestricted', builtInPolicies: everyTool } });
    const moved = await tool(actor.id, 'squad_set_member_workspace', { member_id: target.id, workspace: elsewhere, directories: [], expected_revision: 0 });
    assert.ok(moved.refused, moved.text);
    await stillHeld(target.id);
  });
  await check('agent: no profile tool takes a permission, engine or Model Security field', async () => {
    const agent = await escapee();
    for (const [name, args] of [
      ['squad_update_member_profile', { member_id: agent.id, expected_revision: 0, permissions: { modelSecurityEnabled: false } }],
      ['squad_update_member_profile', { member_id: agent.id, expected_revision: 0, harness: { id: 'codex' } }],
      ['squad_set_member_abilities', { member_id: agent.id, expected_revision: 0, capabilities: [{ id: 'shell.destructive', mode: 'allow' }] }],
      ['squad_set_profile', { op: 'set', permissions: { modelSecurityEnabled: false } }],
      ['squad_set_fallbacks', { fallbacks: [{ engine: 'codex', model: 'codex-second' }], allowAgentChanges: true }],
    ]) { const answer = await tool(agent.id, name, args); assert.ok(answer.refused, `${name} ${answer.text}`); }
    const now = await saved(agent.id);
    assert.equal(now.permissions.workspaceOverrides[folder].modelSecurityEnabled, true);
    assert.equal(now.permissions.modes?.['shell.destructive'], undefined, 'it raised its own access');
    await stillHeld(agent.id);
  });
  await check('agent: the operator abilities tool cannot make an unheld folder', async () => {
    const agent = await escapee();
    const answer = await bridge.api(`/api/control-plane/members/${agent.id}`, 'PATCH', { abilities: { workspace: elsewhere, capabilities: [{ id: 'web.fetch', mode: 'allow' }] }, expectedRevision: 0 });
    assert.equal(answer.success, true, answer.error);
    ranOn(await turn({ agentId: agent.id, workspace: elsewhere }), 'fixture-moa');
  });
  await check('automation: work aimed at another folder is still held', async () => {
    const agent = await escapee();
    ranOn(await turn({ agentId: agent.id, workspace: elsewhere }), 'fixture-moa');
    const routine = await bridge.api('/api/routines', 'POST', { memberId: agent.id, title: 'Elsewhere', instructions: 'Work there.', workspace: elsewhere, model: 'fixture-fantail', schedule: { kind: 'daily', time: '09:00' }, timeZone: 'Pacific/Auckland', enabled: true });
    assert.equal(routine.success, true, routine.error);
    const before = (await calls()).length;
    const started = await bridge.api(`/api/routines/${routine.data.id}/run`, 'POST', {});
    assert.equal(started.success, true, started.error);
    const row = await until(async () => (await calls()).slice(before).find(item => ['turn', 'cli-turn'].includes(item.kind)), 'the automation runs', 25000);
    assert.equal(row.engine, 'autohand');
    assert.equal(row.configModel || row.args[row.args.indexOf('--model') + 1], 'fixture-moa');
  });
  await check('agent: a tool cannot move it to a folder the person left unheld', async () => {
    const agent = await escapee();
    const permissions = { ...agent.permissions, workspaceOverrides: { ...agent.permissions.workspaceOverrides, [elsewhere]: { ...security(), modelSecurityEnabled: false, permissionMode: 'unrestricted', builtInPolicies: everyTool } } };
    assert.equal((await put({ ...agent, permissions }, { profilePatch: { permissions }, changed: ['permissions'] })).success, true);
    const moved = await tool(agent.id, 'squad_set_member_workspace', { member_id: agent.id, workspace: elsewhere, directories: [folder], expected_revision: 1 });
    assert.equal((await saved(agent.id)).workspace, folder, moved.text);
    assert.match(moved.text, /Model Security holds Eva/);
  });
  await check('the person may leave a folder unheld, by saying so there', async () => {
    const agent = await escapee();
    const permissions = { ...agent.permissions, workspaceOverrides: { ...agent.permissions.workspaceOverrides, [elsewhere]: { ...security(), modelSecurityEnabled: false, permissionMode: 'unrestricted' } } };
    assert.equal((await put({ ...agent, permissions }, { profilePatch: { permissions }, changed: ['permissions'] })).success, true);
    const { answer, turns } = await turn({ agentId: agent.id, workspace: elsewhere });
    assert.equal(answer.success, true, answer.error);
    assert.notEqual(turns[0].configModel, 'fixture-moa');
  });
  await check('agent: its own processes cannot use the window’s save', async () => {
    const agent = await escapee();
    const now = await saved(agent.id);
    const off = { ...now.permissions, modelSecurityEnabled: false, workspaceOverrides: { [folder]: { ...now.permissions.workspaceOverrides[folder], modelSecurityEnabled: false } } };
    const answer = await shell(agent.id, 'PUT', `/api/members/${agent.id}/channel-access`, { agent: { ...now, permissions: off }, profilePatch: { permissions: off }, changed: ['permissions'] });
    assert.equal((await saved(agent.id)).permissions.workspaceOverrides[folder].modelSecurityEnabled, true, `a process of the member turned it off: ${JSON.stringify(answer).slice(0, 120)}`);
    assert.equal(answer.status, 403);
    assert.match(answer.error, /Only you can change/);
    const other = await member({ name: 'Noah' });
    assert.equal((await shell(agent.id, 'PUT', `/api/members/${other.id}/channel-access`, { agent: other, profilePatch: { permissions: { permissionMode: 'unrestricted' } } })).status, 403, 'another member’s settings');
    await stillHeld(agent.id);
  });
  await check('agent: its own processes cannot raise access through the operator route', async () => {
    const agent = await escapee();
    const revision = (await saved(agent.id)).profileRevision || 0;
    const answer = await shell(agent.id, 'PATCH', `/api/control-plane/members/${agent.id}`, { abilities: { capabilities: [{ id: 'shell.destructive', mode: 'allow' }] }, expectedRevision: revision });
    assert.equal(answer.status, 403, JSON.stringify(answer).slice(0, 160));
    assert.equal((await shell(agent.id, 'PATCH', `/api/control-plane/members/${agent.id}/workspace`, { workspace: elsewhere, directories: [folder], expectedRevision: revision })).status, 403);
    assert.equal((await shell(agent.id, 'PATCH', `/api/control-plane/members/${agent.id}`, { role: 'Editor', expectedRevision: revision })).status, 200, 'ordinary edits still work');
  });
  console.log(`${failed ? 'FAIL' : 'PASS'} Model Security: ${passed} passed, ${failed} failed. Fixture engines only; no model was called.`);
} catch (error) { console.error(bridge.logs.slice(-3000)); throw error; } finally { await bridge.close(); }
if (failed) process.exit(1);
