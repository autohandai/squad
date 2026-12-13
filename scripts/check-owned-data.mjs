import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mock } from 'node:test';
import { OwnedAgentRepository } from '../server/ownership/repository.mjs';
import { link, mkdtemp, mkdir, open, readFile, readdir, rename, rm, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createOwnershipBroker } from '../server/ownership/broker.mjs';
import { createIdentityService, ownerKey } from '../server/ownership/identity.mjs';
import { createTeamSquadsFlag } from '../server/ownership/team-squads-flag.mjs';
import { ensureDataset, readDataset, stageDataset, publishDataset } from '../server/ownership/datasets.mjs';
import { writePersistentJson } from '../server/persistent-json.mjs';
import { parseBackup } from '../packages/squad-portable/index.mjs';
import { createBridgeClient, createTools } from '../server/control-plane/runtime.mjs';
import { TOOLS, validateArgs } from '../server/control-plane/control-plane.mjs';
import { defaultWorkspaceSetup, createDefaultWorkspace } from '../server/default-workspace.mjs';
import { startBrowser, until } from './lib/reliability-browser.mjs';
import { createTeamService, TEAM_TOOL_NAMES } from '../server/team/service.mjs';
import { SQUAD_TEAM_TOOLS } from '../src/lib/permission-policy.js';
import { createOwnedDataService } from '../server/ownership/data-service.mjs';
import { stampOwnedProfile } from '../server/ownership/profile.mjs';
import { digest as memoryDigest } from '../server/memory/collect.mjs';
import { memoryKey } from '../server/team/store.mjs';

// Exercise the unbundled context flow. check-local-gate covers the sealed runtime.
process.env.AUTOHAND_SQUAD_DEV_OWNER = 'context';

const rootDir = dirname(dirname(fileURLToPath(import.meta.url))), fixture = await mkdtemp(join(tmpdir(), 'squad-owned-data-'));
const serviceRoot = join(fixture, 'squad'), configPath = join(fixture, 'config.json');
let unexpectedCalls = 0;
const provider = createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  const person = req.headers.authorization === 'Bearer fixture-bob' ? 'bob' : 'alice';
  if (req.url === '/v1/profile') res.end(JSON.stringify({ success: true, profile: { id: person, email: `${person}@example.test`, name: person, status: 'active' } }));
  else if (req.url === '/v1/accounts') res.end(JSON.stringify({ success: true, accounts: [{ account: { id: 'team', name: 'Read-only team', type: 'team', accessMode: 'read_only' }, role: 'contributor', permissions: [] }] }));
  else { unexpectedCalls++; res.writeHead(500); res.end('{}'); }
});
await new Promise(ready => provider.listen(0, '127.0.0.1', ready));
const issuer = `http://127.0.0.1:${provider.address().port}`, owner = { kind: 'team', issuer, id: 'team' }, key = ownerKey(owner);
let broker;
try {
  const paths = await ensureDataset(serviceRoot, key);
  if (process.platform !== 'win32') {
    // Replace the file after open and before fstat, exactly as a concurrent
    // channel save can. Keep the interleaving deterministic without sleeps.
    const path = join(paths.dataRoot, 'atomic.json');
    await mkdir(paths.dataRoot, { recursive: true });
    await writeFile(path, '{"revision":1}');
    await writeFile(path + '.next', '{"revision":2}');
    const repository = new OwnedAgentRepository({ ...paths, serviceRoot, owner, actor: 'fixture' });
    const handle = await open(path, 'r');
    const prototype = Object.getPrototypeOf(handle), stat = prototype.stat;
    await handle.close();
    const race = mock.method(prototype, 'stat', async function (...args) {
      await rename(path + '.next', path);
      return stat.apply(this, args);
    }, { times: 1 });
    try {
      assert.deepEqual(await repository.readState('atomic.json'), { revision: 2 }, 'a replaced file is reopened safely');
    } finally { race.mock.restore(); }
    await link(path, path + '.link');
    await assert.rejects(repository.readState('atomic.json'), /Only private ordinary managed files/, 'a second link is still refused');
    await rm(path + '.link');
    await rm(path);
  }
  assert.deepEqual(stampOwnedProfile({ id: 'eva', name: 'Eva' }, owner).ownership, owner);
  assert.throws(() => stampOwnedProfile({ id: 'eva', ownership: { ...owner, id: 'another-team' } }, owner), { code: 'ownership_immutable' });
  const canonical = new Map();
  const seed = async (path, value) => { const text = typeof value === 'string' ? value : JSON.stringify(value); await mkdir(dirname(path), { recursive: true }); await writeFile(path, text); canonical.set(path, text); };
  const managedWorkspace = join(paths.workspaceRoot, 'data', 'workers', 'eva');
  const avatar = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6F3UAAAAASUVORK5CYII=';
  await seed(join(paths.dataRoot, 'channels.json'), { version: 1, channels: [], threads: [], messages: [], agentChannelAccess: { eva: { agent: { id: 'eva', name: 'Eva', role: 'QA', avatar, workspace: managedWorkspace, memory:[{id:'saved-preference',text:'Profile-owned preference.'}],profileFiles:[{section:'memory',fileName:'MEMORY.md',content:'# Notes\n\nProfile document memory.'}], harness: { id: 'claude', model: 'opus' }, future: { 'vendor.example': 'preserved' } }, removed: false } } });
  await seed(join(managedWorkspace, 'src', 'notes.txt'), 'Managed work bytes: 世界\n\0Keep exact.');
  await seed(join(managedWorkspace, '.git', 'config'), 'must-not-export: Git authority');
  await seed(join(managedWorkspace, '.autohand', 'config.json'), {auth:{token:'must-not-export: harness state'}});
  const external = join(fixture, 'external-work.txt'); await seed(external, 'must-not-export: external symlink');
  if (process.platform !== 'win32') await symlink(external, join(managedWorkspace, 'external-link.txt'));
  await seed(join(paths.dataRoot, 'team.json'), { version: 1, memory: [{ id: 'm1', scope: 'member', memberId: 'eva', text: 'Exact private memory.' }, { id: 'm2', scope: 'team', text: 'Shared memory.' }], deliveries: [{ id: 'd1', status: 'running' }] });
  await seed(join(paths.dataRoot, 'routines.json'), { version: 1, routines: [{ id: 'r1', memberId: 'eva', enabled: true, nextAt: '2000-01-01T00:00:00.000Z', instructions: 'Must not run.' }] });
  await seed(join(paths.dataRoot, 'workflows.json'), { version: 1, workflows: [{ id: 'w1', enabled: true, steps: [{ type: 'http', url: `${issuer}/must-not-run` }] }] });
  await seed(join(paths.dataRoot, 'browser-state.json'), { version: 1, messagesByAgent: { eva: [{ id: 'q1', role: 'user', body: 'Keep my current conversation.' }] } });
  await seed(join(paths.dataRoot, 'chats', 'eva', 'past.json'), { id: 'past', memberId: 'eva', title: 'Archived chat', sessions: { secretResume: 'must-not-export' }, messages: [{ id: 'a1', role: 'agent', body: 'Saved answer.' }] });
  await seed(join(paths.appRoot, 'agents', 'eva', 'memory', 'MEMORY.md'), 'Memory bytes: 世界\n\0Exact.');
  const memoryDate='2026-11-10T00:00:00.000Z';
  await seed(join(paths.appRoot,'agents','eva','memory','events','LOG.jsonl'),JSON.stringify({version:1,level:'user',operation:'create',eventId:'event-one',occurredAt:memoryDate,memoryId:'cli-memory',entry:{id:'cli-memory',content:'Canonical CLI memory.',source:'person',createdAt:memoryDate,updatedAt:memoryDate,origin:{sessionId:'historical-provenance'}}})+'\n');
  const memberMemoryId=`member:${memoryDigest('eva\0saved-preference')}`,cliMemoryId=`cli:${memoryDigest('eva\0cli-memory')}`,docMemoryId=`doc:${memoryDigest('profile:eva:MEMORY.md\0'+memoryKey('Profile document memory.'))}`;
  await seed(join(paths.dataRoot,'memory','library.json'),{version:1,settings:{team:true,members:true,profiles:true,cli:true,folders:[],colors:{eva:'#123456'}},groups:[{id:'qa-group',name:'Reviewed knowledge',color:'#123456'}],metadata:{m1:{groupId:'qa-group',tags:['qa'],title:'Curated team memory'},[memberMemoryId]:{groupId:'qa-group',pinned:true},[cliMemoryId]:{tags:['canonical']},[docMemoryId]:{title:'Curated profile note'},'other-record':{title:'Not this member’s metadata'}},links:[{id:'first-link',from:'m1',to:memberMemoryId,relation:'supports'},{id:'second-link',from:memberMemoryId,to:cliMemoryId,relation:'references'}]});
  await seed(join(paths.appRoot, 'agents', 'eva', 'profile', 'PERSONALITY.md'), 'Practical, curious and precise.');
  await seed(join(paths.appRoot, 'agents', 'eva', 'skills', 'qa', 'SKILL.md'), 'Verify actual evidence.');
  await seed(join(paths.appRoot, 'agents', 'eva', 'config.json'), { auth: { token: 'must-not-export' }, mcpServers: { private: { token: 'also-excluded' } } });
  const identity = createIdentityService({ serviceRoot, configPath, origin: issuer, teamSquads: createTeamSquadsFlag({ origin: issuer, serviceRoot, fixed: true }) });
  broker = createOwnershipBroker({ rootDir, serviceRoot, configPath, identity, port: 0 });
  const origin = await broker.listen();
  await writePersistentJson(configPath, { auth: { token: 'fixture-alice' } });
  let context;
  for (let i = 0; i < 200; i++) { context = (await (await fetch(`${origin}/api/ownership/context`)).json()).data; if (context.state === 'ready') break; await new Promise(done => setTimeout(done, 25)); }
  assert.equal(context.state, 'ready');
  const selection = await fetch(`${origin}/api/ownership/select`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-squad-context': context.generation }, body: JSON.stringify({ owner, expectedGeneration: context.generation }) });
  assert.equal(selection.status, 200, await selection.clone().text()); context = (await selection.json()).data;
  const request = (path, init = {}) => fetch(`${origin}${path}`, { ...init, headers: { 'x-squad-context': context.generation, 'content-type': 'application/json', ...init.headers } });
  assert.equal(context.canWrite, false);
  const mcp = createTools(createBridgeClient(origin));
  for (const name of ['get_squad_context', 'list_squad_owners', 'select_squad_owner', 'get_member_data', 'get_member_files', 'get_member_memories', 'export_squad', 'export_member']) assert(TOOLS.some(tool => tool.name === name) && typeof mcp[name] === 'function', `${name} is advertised and implemented`);
  assert(validateArgs(TOOLS.find(tool => tool.name === 'export_member').inputSchema, { member_id: 'eva', format: 'xml' }).length);
  assert.equal((await mcp.get_squad_context()).owner.id, 'team');
  assert.deepEqual((await mcp.list_members()).members.map(member => member.id), ['eva']);
  assert.equal((await mcp.get_member_memories({ member_id: 'eva' })).memories[0].text, 'Exact private memory.');
  const mcpBackup = await mcp.export_member({ member_id: 'eva', format: 'yaml' });
  assert.equal(new URL(mcpBackup.download_url).searchParams.get('context'), context.generation);
  assert.equal((await parseBackup(await (await fetch(mcpBackup.download_url)).text(), 'yaml')).agents[0].id, 'eva');
  const managed = createTeamService({ stateDir: paths.dataRoot, rootDir, bridgeUrl: origin, members: async () => [{ id: 'eva', name: 'Eva' }],
    ownedData: createOwnedDataService({ context: { ...paths, serviceRoot, owner, actor: context.actor, generation: context.generation, canWrite: false }, assertCurrent() {} }),
  });
  assert.deepEqual([...SQUAD_TEAM_TOOLS].sort(), [...TEAM_TOOL_NAMES].sort(), 'managed tool advertisement and permissions agree');
  const work = await managed.openWork({ memberId: 'eva', runId: 'fixture-turn', scope: 'fixture-turn' });
  const managedToken = work.mcpServer.env.AUTOHAND_SQUAD_TEAM_TOKEN;
  const managedCall = (name, args = {}) => managed.dispatch(managedToken, { jsonrpc: '2.0', id: crypto.randomUUID(), method: 'tools/call', params: { name, arguments: args } });
  assert.equal((await managedCall('squad_member_data')).structuredContent.id, 'eva');
  assert.equal((await managedCall('squad_member_data', { member_id: 'other' })).isError, true);
  assert.equal((await managedCall('squad_export_member', { format: 'yaml', owner: { kind: 'team', id: 'another-team' } })).isError, true);
  const selfExport = (await managedCall('squad_export_member', { format: 'yaml' })).structuredContent;
  assert.equal(selfExport.memberCount, 1); assert.equal(selfExport.downloadUrl.includes('context='), false, 'managed exports do not issue an operator context');
  managed.finishWork('fixture-turn');
  await assert.rejects(managedCall('squad_member_data'), /expired|active Squad turn/);
  const members = await request('/api/owned/members');
  assert.equal(members.status, 200, await members.clone().text()); assert.equal((await members.json()).data.members[0].name, 'Eva');
  for (const path of ['/api/harnesses/models', '/api/harnesses/usage', '/api/voice/voices', '/api/git/status?fetch=1']) assert.equal((await request(path)).status, 403, path);
  assert.equal((await request('/api/execute', { method: 'POST', body: '{}' })).status, 403);
  const details = await request('/api/owned/members/eva');
  assert.equal(details.status, 200, await details.clone().text());
  const member = (await details.json()).data; assert.equal(member.conversations.length, 2); assert.equal(member.files.length, 5); assert.equal(member.memories[0].text, 'Exact private memory.');
  assert.deepEqual(new Set(member.memories.map(record=>record.sourceType)),new Set(['team','member','profile','cli']),'retrieval includes the real memory sources, not an imaginary library.entries array');
  assert.equal(member.memories.find(record=>record.sourceType==='cli').sessionId,undefined);
  const curation=member.extensions['ai.autohand.squad'];
  assert.equal(curation.memorySources.length,4);assert.equal(curation.memoryLibrary.links.length,2);
  assert.equal(curation.memoryLibrary.metadata[memberMemoryId].pinned,true);
  assert.equal(curation.memoryLibrary.metadata['other-record'],undefined);
  assert.ok(curation.memorySources.find(record=>record.id===cliMemoryId).fileId,'CLI identity is connected to its exact portable source file');
  const memoryFile = member.files.find(file => file.path === 'member/memory/MEMORY.md');
  assert.equal(await (await request(`/api/owned/members/eva/files/${memoryFile.id}`)).text(), 'Memory bytes: 世界\n\0Exact.');
  for (const format of ['json', 'yaml']) {
    const response = await request('/api/backups', { method: 'POST', body: JSON.stringify({ format }) });
    assert.equal(response.status, 201, await response.clone().text());
    const receipt = (await response.json()).data;
    const download = await request(receipt.downloadUrl), text = await download.text();
    assert.equal(download.status, 200); assert.equal(createHash('sha256').update(text).digest('hex'), receipt.sha256);
    const document = await parseBackup(text, format); assert.deepEqual(document.owner, owner);
    assert.equal(document.agents[0].profile.future['vendor.example'], 'preserved');
    assert.equal(document.shared.data.memories.length, 1); assert.equal(text.includes('must-not-export'), false);
    assert.equal(document.files.length, 5); assert.equal(document.agents[0].routines[0].enabled, true, 'export preserves intent; import must pause it');
    assert.equal(document.agents[0].profile.avatar, avatar, 'custom avatar data is self-contained and exact');
    const workFile = document.agents[0].files.find(file=>file.path.endsWith('/src/notes.txt'));
    assert.ok(workFile); assert.equal(workFile.kind, 'other');
    const content=document.files.find(file=>file.id===workFile.id && file.agentId==='eva');
    assert.equal(Buffer.from(content.content,'base64').toString('utf8'), await readFile(join(managedWorkspace,'src','notes.txt'),'utf8'));
    assert.ok(document.omissions.some(item=>item.path.endsWith('/.git')));
    assert.equal(document.agents[0].extensions['ai.autohand.squad'].managedWorkspaces.length,1);
  }
  for (const [path, expected] of canonical) assert.equal(await readFile(path, 'utf8'), expected, `passive worker must not repair or recover ${path}`);
  assert.equal(unexpectedCalls, 0);
  assert.equal((await readDataset(serviceRoot, key)).datasetId, paths.datasetId);
  const staged = await stageDataset(serviceRoot, key);
  await assert.rejects(publishDataset(serviceRoot, key, staged, crypto.randomUUID()), { code: 'dataset_changed' });
  assert.equal((await readDataset(serviceRoot, key)).datasetId, paths.datasetId, 'failed publication preserves pointer');
  const raceKey = 'c'.repeat(64), initial = await ensureDataset(serviceRoot, raceKey);
  const contenders = await Promise.all([stageDataset(serviceRoot, raceKey), stageDataset(serviceRoot, raceKey)]);
  const published = await Promise.allSettled(contenders.map(staged => publishDataset(serviceRoot, raceKey, staged, initial.datasetId)));
  assert.equal(published.filter(result => result.status === 'fulfilled').length, 1, 'exactly one concurrent publisher may succeed');
  assert.equal((await readDataset(serviceRoot, raceKey)).datasetId, published.find(result => result.status === 'fulfilled').value.datasetId);
  const ownerFiles = await readdir(join(serviceRoot, 'owners', key)); assert(ownerFiles.includes('current.json'));
  const fakeHome = join(fixture, 'home'); await mkdir(join(fakeHome, 'Documents', 'autohand-desktop'), { recursive: true });
  const consentA = { stateDir: join(fixture, 'consent-a'), ownerKey: 'a'.repeat(64) }, consentB = { stateDir: join(fixture, 'consent-b'), ownerKey: 'b'.repeat(64) };
  assert.equal(defaultWorkspaceSetup(fakeHome, consentA).needsReuseConsent, true);
  await assert.rejects(createDefaultWorkspace(fakeHome, false, consentA), /Choose Create folder/);
  await createDefaultWorkspace(fakeHome, true, consentA);
  assert.equal(defaultWorkspaceSetup(fakeHome, consentA).ready, true); assert.equal(defaultWorkspaceSetup(fakeHome, consentB).ready, false);
  if (process.argv.includes('--browser')) {
    const browser = await startBrowser({ disableBackForwardCache: true });
    try {
      await browser.navigate(`${origin}/squad`);
      await until(() => browser.evaluate("document.body.innerText.includes('This team is read-only')"), 'passive view renders');
      await browser.evaluate("[...document.querySelectorAll('button')].find(button => button.innerText.includes('Eva')).click()");
      await until(() => browser.evaluate("document.body.innerText.includes('Current conversation')"), 'member conversations render');
      await browser.click('Export Eva as JSON');
      await until(() => browser.evaluate("document.body.innerText.includes('Download verified JSON backup')"), 'browser export receipt');
      assert.equal(await browser.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), true);
      await browser.screenshot('.codex-artifacts/ownership/read-only-desktop.png');
      await browser.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      assert.equal(await browser.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), true);
      await browser.screenshot('.codex-artifacts/ownership/read-only-phone.png');
      assert.deepEqual(browser.errors, []);
    } finally { await browser.close(); }
  }
  await writePersistentJson(configPath, { auth: { token: 'fixture-bob' } });
  await until(async () => (await (await fetch(`${origin}/api/ownership/context`)).json()).data.actor?.id === 'bob', 'account B verified');
  await assert.rejects(mcp.get_member_data({ member_id: 'eva' }), /context|account|expired/i, 'old MCP never retargets to account B');
  await assert.rejects(mcp.select_squad_owner({ owner }), /Reconnect|changed/i, 'scope selection cannot rebind an operator to a different actor');
  console.log('Real passive worker: owned retrieval, JSON/YAML exact files, MCP tools and account binding, credential exclusion, unchanged canonical records, no provider/execution probes, owner-specific folder consent and dataset CAS passed.');
} finally { await broker?.close(); await new Promise(done => provider.close(done)); await rm(fixture, { recursive: true, force: true }); }
