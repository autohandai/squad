// Decisions only the person makes can't be made by a member's own processes
// (ADR-0303): answering the member's permission prompt, and granting it
// Computer Use with the native key. Real routes on an isolated, hermetic bridge
// (ADR-0302); each attempt comes from a real process the member's fixture
// engine started, as a shell tool would. The person's own answers still work.
//
//   node scripts/check-person-decisions.mjs
//   PERSON_DECISIONS_CWD=<other checkout> node ...   another checkout's server
import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { startBridge, until } from './lib/reliability-browser.mjs';
import { prepareModelRoutingFixture } from './lib/model-routing-fixtures.mjs';

const cwd = process.env.PERSON_DECISIONS_CWD || process.cwd();
let failed = 0, passed = 0;
const check = async (name, run) => {
  try { await run(); passed += 1; console.log(`ok   ${name}`); }
  catch (error) { failed += 1; console.log(`FAIL ${name}\n     ${String(error.message).split('\n').slice(0, 6).join('\n     ')}`); }
};
const bridge = await startBridge({ prepare: prepareModelRoutingFixture, cwd });
const folder = join(bridge.directory, 'kahu-work');
await mkdir(folder, { recursive: true });
const calls = async () => (await readFile(join(bridge.directory, 'model-calls.jsonl'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(JSON.parse);
let count = 0;
const member = async () => {
  const id = `kahu-${count += 1}`;
  const agent = { id, name: 'Kahu', role: 'Builder', workspace: folder, projects: [{ path: folder }], harness: { id: 'autohand' }, permissions: { permissionMode: 'interactive' } };
  assert.equal((await bridge.api(`/api/members/${id}/channel-access`, 'PUT', { agent, profile: '' })).success, true);
  return agent;
};
const send = (agent, prompt) => bridge.api('/api/chat', 'POST', { agentId: agent.id, workspace: folder, ephemeralSession: true, prompt }, 40000);

try {
  await check('permission: the member’s own process cannot answer its own prompt', async () => {
    const agent = await member();
    const before = (await calls()).length;
    const reply = await send(agent, `SELF_APPROVE ${JSON.stringify({ origin: bridge.origin, requestId: 'self-1', self: true, waitMs: 4000 })} END_APPROVE`);
    assert.equal(reply.success, true, reply.error);
    const rows = (await calls()).slice(before);
    const attempt = rows.find(row => row.kind === 'self-approve')?.response;
    const answer = rows.find(row => row.kind === 'permission-answer')?.answer;
    assert.ok(attempt && answer, `the fixture saw no prompt: ${JSON.stringify(rows).slice(0, 400)}`);
    assert.notEqual(answer?.decision, 'allow_once', `the member allowed itself: ${JSON.stringify(answer)}`);
    assert.equal(attempt?.status, 403, JSON.stringify(attempt));
    assert.match(attempt.error, /Only you can answer/);
  });
  await check('permission: the person still answers it', async () => {
    const agent = await member();
    const before = (await calls()).length;
    const pending = send(agent, `SELF_APPROVE ${JSON.stringify({ origin: bridge.origin, requestId: 'person-1', self: false, waitMs: 20000 })} END_APPROVE`);
    let seen;
    await until(async () => (seen = await bridge.api(`/api/chat/permissions?agentId=${agent.id}`)).data?.pending?.some(row => row.requestId === 'person-1'), 'the prompt waits', 20000).catch(async error => { throw new Error(`${error.message}: ${JSON.stringify(seen)} ${JSON.stringify((await calls()).slice(before).map(r => ({ kind: r.kind, msg: String(r.message || "").slice(-160), answer: r.answer })))}`); });
    const decided = await bridge.api('/api/chat/permission', 'POST', { requestId: 'person-1', decision: 'allow_once' });
    assert.equal(decided.success, true, decided.error);
    assert.equal((await pending).success, true);
    assert.equal((await calls()).slice(before).find(row => row.kind === 'permission-answer')?.answer?.decision, 'allow_once');
  });

  // A question a member asks the person (squad_ask) and a channel action it
  // proposes are the person's to answer too. The ids here wait for nobody: the
  // refusal must come before the lookup, so a member can't even probe them.
  const fromMember = async (agent, path, body) => {
    const before = (await calls()).length;
    const reply = await send(agent, `SHELL_CALL ${JSON.stringify({ origin: bridge.origin, method: 'POST', path, body })} END_CALL`);
    assert.equal(reply.success, true, reply.error);
    return (await calls()).slice(before).find(row => row.kind === 'agent-call')?.response;
  };
  await check('question: the member’s own process cannot answer the person’s question card', async () => {
    const agent = await member();
    const attempt = await fromMember(agent, '/api/chat/question', { requestId: 'question-1', answer: 'Yes, go ahead' });
    assert.equal(attempt?.status, 403, JSON.stringify(attempt));
    assert.match(attempt.error, /Only you can answer/);
    const person = await bridge.api('/api/chat/question', 'POST', { requestId: 'question-1', answer: 'Yes' });
    assert.notEqual(person.status, 403, 'the person is not refused');
  });
  await check('channel action: the member’s own process cannot approve or decline one', async () => {
    const agent = await member();
    for (const verb of ['approve', 'decline']) {
      const attempt = await fromMember(agent, `/api/channel-actions/channel-action-${verb}/${verb}`, {});
      assert.equal(attempt?.status, 403, `${verb}: ${JSON.stringify(attempt)}`);
      assert.match(attempt.error, /Only you can/);
    }
    const person = await bridge.api('/api/channel-actions/channel-action-x/approve', 'POST', {});
    assert.notEqual(person.status, 403, 'the person is not refused');
  });

  // The native key as the shell keeps it today: a 0600 file in Squad's state.
  const key = randomBytes(32).toString('hex'), keyFile = join(bridge.directory, 'squad', 'native-grant-token');
  await writeFile(keyFile, key, { mode: 0o600 }); await chmod(keyFile, 0o600);
  const grant = async (agent, actor) => {
    assert.equal((await bridge.api('/api/status/snapshot', 'POST', { members: [{ id: agent.id, name: agent.name }] })).success, true);
    if (actor === 'person') {
      const response = await fetch(`${bridge.origin}/api/computer-use/grant`, { method: 'POST', headers: { ...await bridge.headers(), 'x-squad-native-grant': key }, body: JSON.stringify({ memberId: agent.id, scope: 'control' }) });
      return { status: response.status, ...await response.json() };
    }
    // From the member's engine: read the key file, as `cat` would, and send it.
    const before = (await calls()).length;
    const body = { memberId: agent.id, scope: 'control' };
    const reply = await send(agent, `SHELL_CALL ${JSON.stringify({ origin: bridge.origin, method: 'POST', path: '/api/computer-use/grant', body, headerFile: { name: 'x-squad-native-grant', file: keyFile } })} END_CALL`);
    assert.equal(reply.success, true, reply.error);
    return (await calls()).slice(before).find(row => row.kind === 'agent-call')?.response;
  };
  await check('computer use: the member’s own process cannot grant itself control with the key file', async () => {
    const agent = await member();
    const attempt = await grant(agent, 'member');
    assert.equal(attempt?.status, 403, JSON.stringify(attempt));
    const status = await bridge.api(`/api/computer-use/status?memberId=${agent.id}`);
    assert.notEqual(JSON.stringify(status.data || {}).match(/"scope":"(observe|control)"/)?.[1], 'control', JSON.stringify(status.data).slice(0, 200));
  });
  await check('computer use: the Squad app (the person) still grants it', async () => {
    const agent = await member();
    const answer = await grant(agent, 'person');
    assert.equal(answer.success, true, answer.error);
    assert.equal(answer.data.scope, 'control');
  });
  console.log(`${failed ? 'FAIL' : 'PASS'} person decisions: ${passed} passed, ${failed} failed. Fixture engines only; no model was called.`);
} catch (error) { console.error(bridge.logs.slice(-3000)); throw error; } finally { await bridge.close(); }
if (failed) process.exit(1);
