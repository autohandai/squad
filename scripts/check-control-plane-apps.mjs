// What a connected app can do beyond asking and reading (ADR-0359), against a
// real bridge with offline fixture engines. No model is called.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fileToAttach } from '../server/control-plane/attach.mjs';
import { createResources } from '../server/control-plane/resources.mjs';
import { createBridgeClient, createRpcHandler, createTools } from '../server/control-plane/runtime.mjs';
import { TOOLS } from '../server/control-plane/control-plane.mjs';
import { TOOL_GROUPS, allowedTools, scopedTools } from '../server/control-plane/tool-groups.mjs';
import { normalizeScope } from '../server/ownership/mcp-scope.mjs';
import { createEventFeed } from '../server/routes/squad-events.route.mjs';
import { prepareModelRoutingFixture } from './lib/model-routing-fixtures.mjs';
import { startBridge, until } from './lib/reliability-browser.mjs';

const bridge = await startBridge({ prepare: prepareModelRoutingFixture, cwd: fileURLToPath(new URL('../', import.meta.url)) });
let passed = 0;
const check = async (name, run) => { try { await run(); passed += 1; console.log(`ok   ${name}`); } catch (error) { console.log(`FAIL ${name}\n     ${String(error.stack).split('\n').slice(0, 6).join('\n     ')}`); process.exitCode = 1; } };
try {
  const folder = join(bridge.directory, 'app-work');
  await mkdir(folder, { recursive: true });
  const client = createBridgeClient(bridge.origin), tools = createTools(client);
  const member = async (name) => (await tools.create_member({ request_id: `app-${name}`, name, role: 'Engineer', workspace: folder, engine: 'codex' })).id;
  const [ana, ben] = [await member('Ana'), await member('Ben')];
  const refused = (work, pattern) => assert.rejects(work, (error) => pattern.test(error.message) || assert.fail(`${error.message} does not match ${pattern}`));

  await check('tasks: corrected, given to someone else and cancelled while they wait', async () => {
    // Paused, so nothing starts while the check looks at the queue.
    await client.post(`/api/queues/${ana}/pause`); await client.post(`/api/queues/${ben}/pause`);
    const task = await tools.assign_task({ member_id: ana, title: 'Chek the build', detail: 'First', request_id: 't1' });
    const fixed = await tools.update_task({ task_id: task.task_id, title: 'Check the build', detail: 'Second' });
    assert.equal(fixed.status, 'queued'); assert.notEqual(fixed.message_id, task.message_id, 'a new queue entry carries the new words');
    let queue = await tools.get_member_queue({ member_id: ana });
    assert.deepEqual(queue.items.map((item) => item.status), ['cancelled', 'queued']); assert.match(queue.items[1].text, /Check the build[\s\S]*Second/);
    const again = await tools.assign_task({ member_id: ana, title: 'Chek the build', detail: 'First', request_id: 't1' });
    assert.equal(again.task_id, task.task_id, 'a late retry of the first request adds nothing'); assert.equal(again.duplicate, true);
    const moved = await tools.reassign_task({ task_id: task.task_id, member_id: ben });
    assert.equal(moved.member_id, ben);
    queue = await tools.get_member_queue({ member_id: ana }); assert.ok(queue.items.every((item) => item.status === 'cancelled'), 'the first member no longer has it');
    const held = await tools.get_task({ task_id: task.task_id });
    assert.equal(held.memberId, ben); assert.equal(held.status, 'open', 'the end of the old entry does not block the moved task'); assert.ok(held.history.some((row) => row.event === 'reassigned'));
    await refused(tools.reassign_task({ task_id: task.task_id, member_id: ben }), /already has the task/);
    await refused(tools.reassign_task({ task_id: task.task_id, member_id: 'nobody' }), /./);
    assert.equal((await tools.get_task({ task_id: task.task_id })).memberId, ben, 'a refused move changes nothing');
    const cancelled = await tools.cancel_task({ task_id: task.task_id, reason: 'Not needed' });
    assert.equal(cancelled.status, 'blocked'); assert.match(cancelled.outcome, /Cancelled: Not needed/);
    assert.ok((await tools.list_tasks({ status: 'all' })).tasks.some((row) => row.id === task.task_id), 'it is kept');
    await refused(tools.update_task({ task_id: task.task_id }), /title or detail/);
    await client.post(`/api/queues/${ana}/resume`); await client.post(`/api/queues/${ben}/resume`);
  });
  await check('memory: added, corrected against a stale copy, and never a secret', async () => {
    const saved = await tools.add_memory({ text: 'Releases go out on Thursdays.', tags: ['release'] });
    const found = await tools.read_memory({ memory_id: saved.memory_id });
    assert.equal(found.text, 'Releases go out on Thursdays.'); assert.equal(found.authorName || saved.saved_by, 'A connected app', 'the library says where it came from');
    await tools.update_memory({ memory_id: saved.memory_id, text: 'Releases go out on Fridays.', expected_text: found.text });
    await refused(tools.update_memory({ memory_id: saved.memory_id, text: 'Never.', expected_text: found.text }), /./);
    assert.equal((await tools.read_memory({ memory_id: saved.memory_id })).text, 'Releases go out on Fridays.');
    await refused(tools.add_memory({ text: `The key is sk-live-${'A1b2'.repeat(10)}` }), /password or key|secret/i);
    await refused(tools.add_memory({ text: 'Only for one', scope: 'member' }), /member_id/);
  });
  await check('usage: engines, their limits and each member’s tokens, even with the display switched off', async () => {
    const usage = await tools.get_usage();
    assert.ok(Array.isArray(usage.engines) && usage.members.some((row) => row.member_id === ana && row.engine === 'codex' && row.tokens === 0), JSON.stringify(usage));
    assert.ok(usage.engines.some((row) => row.engine === 'codex'), 'asking reads it although the quick chat does not show it');
    assert.deepEqual((await tools.get_usage({ member_id: ben })).members.map((row) => row.member_id), [ben]);
    await refused(tools.get_usage({ member_id: 'nobody' }), /not found/);
    const fake = createTools({ get: async (path) => (path.startsWith('/api/harnesses/usage') ? { harnesses: [{ id: 'codex', label: 'Codex', status: 'available', windows: [{ label: 'Weekly', usedPercent: 91, resetsAt: 'soon' }] }] } : path === '/api/analytics' ? { usage: { byMember: [{ key: 'a', totalTokens: 12, runs: 2 }] } } : { agentChannelAccess: { a: { agent: { id: 'a', name: 'A', harness: { id: 'codex' } } }, b: { agent: { id: 'b', name: 'B', harness: { id: 'pi' } } } } }) });
    assert.deepEqual((await fake.get_usage()).members.map((row) => [row.near_limit, row.tokens]), [[true, 12], [null, 0]]);
  });
  await check('changes: a reviewer reads the diff of a member’s folder, without its secrets', async () => {
    const git = (...args) => execFileSync('git', ['-c', 'user.name=Check', '-c', 'user.email=check@localhost', '-c', 'commit.gpgsign=false', ...args], { cwd: folder });
    await refused(tools.get_changes({ member_id: ana }), /not a Git project/);
    git('init', '-q'); await writeFile(join(folder, 'app.js'), 'one\ntwo\n'); await writeFile(join(folder, 'old.txt'), 'bye\n'); git('add', '-A'); git('commit', '-qm', 'start');
    const before = execFileSync('git', ['status', '--porcelain'], { cwd: folder }).toString();
    await writeFile(join(folder, 'app.js'), 'one\nthree\n'); await writeFile(join(folder, 'new file.js'), 'fresh\n'); await writeFile(join(folder, '.env'), 'TOKEN=hidden-value\n'); await rm(join(folder, 'old.txt'));
    const found = await tools.get_changes({ member_id: ana });
    assert.deepEqual(found.files.map((row) => [row.path, row.status]).sort(), [['.env', 'new'], ['app.js', 'changed'], ['new file.js', 'new'], ['old.txt', 'changed']]);
    assert.match(found.patch, /-two\n\+three/); assert.match(found.patch, /\+fresh/); assert.ok(!found.patch.includes('hidden-value'), 'a secrets file is not shown'); assert.ok(found.files.find((row) => row.path === '.env').withheld);
    assert.equal(before, ''); assert.equal(execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: folder }).toString(), '', 'the index is untouched');
    const one = await tools.get_changes({ member_id: ana, file: 'app.js' }); assert.deepEqual(one.files.map((row) => row.path), ['app.js']);
    await refused(tools.get_changes({ member_id: ana, folder: '/etc' }), /one of the member's folders/);
    await refused(tools.get_changes({ member_id: ana, thread_id: 'none' }), /./);
  });
  await check('files: attached by contents or path, passed on with a message and a task, private ones refused', async () => {
    const note = await tools.attach_file({ name: 'notes.md', text: '# Hello' });
    const picture = await tools.attach_file({ name: 'shot.png', content_base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' });
    assert.equal(picture.kind, 'image');
    await client.post(`/api/queues/${ben}/pause`);
    const sent = await tools.message_member({ member_id: ben, text: 'Look at these', attachment_ids: [note.attachment_id, picture.attachment_id] });
    let queue = await tools.get_member_queue({ member_id: ben });
    assert.deepEqual(queue.items.find((item) => item.id === sent.message_id).attachments.map((file) => file.name), ['notes.md', 'shot.png']);
    const task = await tools.assign_task({ member_id: ben, title: 'Read it', request_id: 'with-file', attachment_ids: [note.attachment_id] });
    const revised = await tools.update_task({ task_id: task.task_id, detail: 'Twice' });
    queue = await tools.get_member_queue({ member_id: ben });
    assert.deepEqual(queue.items.find((item) => item.id === revised.message_id).attachments.map((file) => file.name), ['notes.md'], 'a corrected task keeps its files');
    await refused(tools.message_member({ member_id: ben, text: 'x', attachment_ids: ['aaaaaaaaaaaaaaaa'] }), /attachment/i);
    await client.post(`/api/queues/${ben}/resume`);
    const home = join(bridge.directory, 'attach-home'), at = { home, temporary: join(home, 'none') };
    await mkdir(join(home, '.ssh'), { recursive: true }); await mkdir(join(home, 'Desktop')); 
    for (const [name, words] of [['.ssh/config', 'x'], ['Desktop/shot.txt', 'seen'], ['Desktop/server.pem', 'x'], ['.env', 'x']]) await writeFile(join(home, name), words);
    await symlink(join(home, '.ssh/config'), join(home, 'Desktop/harmless.txt'));
    assert.equal((await fileToAttach({ path: join(home, 'Desktop/shot.txt') }, at)).bytes.toString(), 'seen');
    for (const name of ['.ssh/config', 'Desktop/server.pem', '.env', 'Desktop/harmless.txt']) await refused(fileToAttach({ path: join(home, name) }, at), /private/);
    await refused(fileToAttach({ path: '/etc/hosts' }, at), /home or temporary/); await refused(fileToAttach({ path: join(home, 'Desktop') }, at), /not a folder/); await refused(fileToAttach({ text: 'a', path: '/a' }, at), /exactly one/);
  });
  await check('recipes and workflows: listed, started, followed', async () => {
    const saved = (await client.post('/api/recipes', { name: 'Morning check', prompt: 'Check the build and say what broke.', memberId: ben })).recipe;
    assert.deepEqual((await tools.list_recipes({ query: 'build' })).recipes.map((row) => [row.recipe_id, row.member_id]), [[saved.id, ben]]);
    const ran = await tools.run_recipe({ recipe_id: saved.id, details: 'Only the web app.' });
    const queue = await tools.get_member_queue({ member_id: ben }); assert.match(queue.items.find((item) => item.id === ran.message_id).text, /what broke\.\n\nOnly the web app/);
    await refused(tools.run_recipe({ recipe_id: 'none' }), /not found/);
    const { channel } = await tools.create_channel({ name: 'flow', member_ids: [ana] });
    const flow = await client.post(`/api/channels/${channel.id}/workflows`, { name: 'Release', enabled: true, dispatch: 'bridge', trigger: { type: 'message', pattern: 'release' }, steps: [{ id: 's1', memberId: ana, prompt: 'Publish it', approval: true }] });
    const [row] = (await tools.list_workflows({ channel_id: channel.id })).workflows;
    assert.equal(row.workflow_id, flow.id); assert.equal(row.steps.length, 1);
    const started = await tools.run_workflow({ workflow_id: flow.id, message: 'Version 2' }); assert.ok(started.run_id, JSON.stringify(started));
    const read = await tools.get_workflow_run({ run_id: started.run_id }); assert.equal(read.name, 'Release'); assert.equal(read.status, 'waiting_approval'); assert.equal(read.waiting_for_approval_of, 's1');
    assert.ok((await tools.list_pending_approvals()).pending.some((item) => item.kind === 'workflow' && item.summary === 'Continue Release: Publish it'), 'and the person is told');
    await refused(tools.run_workflow({ workflow_id: 'none' }), /not found/);
  });
  await check('events: told when work finishes or needs the person, once, from the last cursor', async () => {
    const { cursor, events } = await tools.wait_for_events(); assert.deepEqual(events, [], 'nothing from before');
    const begun = Date.now(), waiting = tools.wait_for_events({ cursor, member_id: ana, kinds: ['finished'], timeout_ms: 20_000 });
    const sent = await tools.message_member({ member_id: ana, text: 'Say hello' });
    const told = await waiting;
    assert.ok(told.events.some((row) => row.what === 'message' && row.message_id === sent.message_id && row.member_id === ana), JSON.stringify(told));
    assert.ok(Date.now() - begun < 15_000); assert.equal(told.events.length, 1, `one event for one reply: ${JSON.stringify(told.events)}`);
    const quiet = await tools.wait_for_events({ cursor: told.cursor, kinds: ['needs_you'], timeout_ms: 1000 }); assert.deepEqual(quiet.events, []); assert.ok(quiet.waited_ms >= 900);
    assert.equal((await tools.wait_for_events({ cursor: 'another.4', timeout_ms: 1000 })).missed, true, 'a cursor from before a restart says so');
    const feed = createEventFeed({ boot: 'b' }); const at = feed.cursor();
    for (const event of [{ name: 'vault.request.pending', type: 'secret', requestId: 'v', title: 'OPENAI_KEY', memberId: 'm' }, { name: 'run.finished', runId: 'q', quiet: true }, { name: 'member.request.pending', requestId: 'r', summary: 'Set model', memberId: 'm' }]) feed.note(event);
    assert.deepEqual(feed.read({ since: at }).events.map((row) => [row.kind, row.what, row.summary]), [['needs_you', 'secret', 'A secret is needed'], ['needs_you', 'change', 'Set model']]);
    for (let index = 0; index < 600; index += 1) feed.note({ name: 'goal.finished', goal: { id: String(index), status: 'completed' } });
    assert.equal(feed.read({ since: at }).missed, true, 'more than is kept is announced');
  });
  await check('resources and prompts: a member, channel, artifact list and recipe from the app’s own menu', async () => {
    const handle = createRpcHandler(tools, { bridgeUrl: bridge.origin, resources: createResources(client, tools) });
    const sent = []; let serial = 0;
    const ask = async (method, params = {}) => { const answer = await handle({ jsonrpc: '2.0', id: ++serial, method, params }, { notify: (message) => sent.push(message) }); if (answer.error) throw Object.assign(new Error(answer.error.message), { code: answer.error.code }); return answer.result; };
    assert.deepEqual((await ask('initialize')).capabilities.resources, { subscribe: true, listChanged: false });
    const { resources } = await ask('resources/list');
    const pick = (name) => resources.find((row) => row.name === name)?.uri;
    assert.ok(pick('Ana') && pick('#flow') && pick('approvals') && pick('tasks'), JSON.stringify(resources));
    const read = async (uri) => (await ask('resources/read', { uri })).contents[0].text;
    assert.match(await read(pick('Ana')), /# Ana\nEngineer, runs on codex[\s\S]*Say hello/); assert.match(await read(pick('#flow')), /# #flow/); assert.match(await read('squad://approvals'), /workflow: Continue Release/); assert.match(await read('squad://tasks'), /Check the build/);
    await refused(ask('resources/read', { uri: 'file:///etc/passwd' }), /Unknown resource/); await refused(ask('resources/read', { uri: 'squad://members/..%2F..' }), /./);
    assert.equal((await ask('resources/templates/list')).resourceTemplates.length, 3);
    const { prompts } = await ask('prompts/list'); assert.ok(prompts.some((row) => row.title === 'Morning check')); assert.ok(prompts.every((row) => !row.text));
    assert.match((await ask('prompts/get', { name: 'ask_member', arguments: { member: 'Ana', question: 'Ready?' } })).messages[0].content.text, /Ask Ana[\s\S]*Ready\?/);
    await refused(ask('prompts/get', { name: 'ask_member', arguments: {} }), /Missing: member, question/);
    await ask('resources/subscribe', { uri: 'squad://tasks' }); await new Promise((done) => setTimeout(done, 500));
    await tools.message_member({ member_id: ana, text: 'Again' });
    await until(() => sent.length > 0, 'an update'); assert.deepEqual(sent[0], { jsonrpc: '2.0', method: 'notifications/resources/updated', params: { uri: 'squad://tasks' } });
    await ask('resources/unsubscribe', { uri: 'squad://tasks' }); handle.close();
    await refused(ask('resources/subscribe', { uri: 'squad://members/x' }), /can be subscribed/);
  });
  await check('connections: read only, give work, and some members only, enforced by the bridge itself', async () => {
    const connect = async (scope) => {
      const minted = await client.post('/api/ownership/tokens', { kind: 'mcp', label: 'App', ...scope });
      const own = createBridgeClient(bridge.origin, { headers: { 'x-squad-mcp-token': minted.token } });
      const saved = await own.get('/api/ownership/mcp-scope');
      return { minted, raw: own, saved, offered: allowedTools(TOOLS, saved).map((tool) => tool.name), tools: scopedTools(createTools(own), TOOLS, async () => saved) };
    };
    const reader = await connect({ access: 'read' });
    assert.ok(reader.offered.includes('list_tasks') && !reader.offered.some((name) => ['message_member', 'delete_channel', 'reset_squad_data'].includes(name)));
    assert.ok((await reader.tools.list_members()).total >= 2);
    await refused(reader.tools.message_member({ member_id: ana, text: 'x' }), /may not use message_member/);
    // Past its MCP server, straight at the bridge.
    await refused(reader.raw.post(`/api/queues/${ana}/items`, { text: 'x', workspace: folder }), /may only read/);
    await refused(reader.raw.put('/api/channels/sync', {}), /may only read/); await refused(reader.raw.post('/api/ownership/cloud/reconnect'), /may only read/);

    const worker = await connect({ access: 'work' });
    assert.ok(worker.offered.includes('assign_task') && !worker.offered.some((name) => ['create_member', 'set_model', 'delete_group_chat', 'update_memory'].includes(name)));
    assert.equal((await worker.tools.message_member({ member_id: ana, text: 'Hello' })).member_id, ana);
    await refused(worker.raw.patch(`/api/control-plane/members/${ana}`, {}), /not change or remove/); await refused(worker.raw.delete('/api/channels/x'), /not change or remove/);

    const one = await connect({ access: 'work', memberIds: [ana] });
    assert.deepEqual((await one.tools.list_members()).members.map((row) => row.id), [ana]);
    assert.equal((await one.tools.message_member({ text: 'Only you' })).member_id, ana, 'a single member needs no naming');
    await refused(one.tools.message_member({ member_id: ben, text: 'x' }), /may only work with/); await refused(one.tools.wait_for_reply({ run_id: 'any' }), /name the member/); assert.ok(!one.offered.includes('list_channels') && !one.offered.includes('send_message'));
    for (const [path, body] of [[`/api/queues/${ben}/items`, { text: 'x', workspace: folder }], ['/api/runs', { agentId: ben, workspace: folder, prompt: 'x' }], ['/api/work/assign', { memberId: ben, title: 'x', requestId: 'n' }], ['/api/memory', { text: 'Everyone reads this', scope: 'team' }], ['/api/channels/x/workflows/y/run', {}]]) await refused(one.raw.post(path, body), /members the person chose/);
    const bens = await tools.assign_task({ member_id: ben, title: 'Private to Ben', request_id: 'scope-1' }), anas = await one.tools.assign_task({ member_id: ana, title: 'For Ana', request_id: 'scope-2' });
    await refused(one.tools.cancel_task({ task_id: bens.task_id }), /members the person chose/); await refused(one.tools.get_task({ task_id: bens.task_id }), /may only work with/);
    await refused(one.raw.post(`/api/work/${anas.task_id}/reassign`, { memberId: ben }), /members the person chose/);
    assert.equal((await one.tools.get_task({ task_id: anas.task_id })).title, 'For Ana', 'a request with a checked body arrives whole');

    assert.deepEqual((await client.get('/api/ownership/tokens')).tokens.map((row) => row.scope.access), ['read', 'work', 'work']);
    await client.delete(`/api/ownership/tokens/${one.minted.id}`);
    await refused(one.raw.get('/api/ownership/mcp-scope'), /was removed/);
    assert.equal(normalizeScope(undefined).access, 'full', 'a connection from before keeps what it had');
  });
  await check('tool groups: an app loads only what it asked for, over the real stdio server', async () => {
    const minted = await client.post('/api/ownership/tokens', { kind: 'mcp', label: 'Small', groups: ['chat', 'tasks'] });
    const offered = (groups) => new Promise((done, failed) => {
      const child = spawn(process.execPath, [fileURLToPath(new URL('../server/control-plane/mcp-server.mjs', import.meta.url)), '--bridge', bridge.origin], { env: { PATH: process.env.PATH, AUTOHAND_SQUAD_MCP_TOKEN: minted.token, AUTOHAND_SQUAD_MCP_TOOLS: groups }, stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '', err = ''; child.stdout.on('data', (data) => { out += data; if (out.includes('\n')) child.stdin.end(); }); child.stderr.on('data', (data) => { err += data; });
      child.once('error', failed); child.once('exit', (code) => (code ? failed(new Error(err)) : done(JSON.parse(out).result.tools)));
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n`);
    });
    const size = (tools) => JSON.stringify(tools).length;
    const both = await offered(''), chat = await offered('chat');
    assert.ok(chat.some((tool) => tool.name === 'message_member') && !chat.some((tool) => tool.name === 'assign_task')); assert.ok(both.some((tool) => tool.name === 'assign_task') && !both.some((tool) => tool.name === 'delete_channel'));
    assert.ok(size(chat) < size(TOOLS) / 4, `${size(chat)} of ${size(TOOLS)}`);
    await refused(offered('chat,nonsense'), /Unknown tool group nonsense/);
    for (const { name } of TOOLS) assert.ok(TOOL_GROUPS.some((group) => allowedTools(TOOLS, { groups: [group] }).some((tool) => tool.name === name)), `${name} is in a group`);
    await client.delete(`/api/ownership/tokens/${minted.id}`);
  });
  // MORE
} finally { await bridge.close(); }
console.log(`${process.exitCode ? 'FAILED' : 'Connected app checks passed'} (${passed}).`);
