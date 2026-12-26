// What a connected app can do beyond asking and reading (ADR-0359), against a
// real bridge with offline fixture engines. No model is called.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBridgeClient, createTools } from '../server/control-plane/runtime.mjs';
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
  // MORE
} finally { await bridge.close(); }
console.log(`${process.exitCode ? 'FAILED' : 'Connected app checks passed'} (${passed}).`);
