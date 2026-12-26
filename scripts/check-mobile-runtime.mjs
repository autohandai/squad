import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startMobileFixture } from './lib/mobile-fixture.mjs';
import { sealPacket, openPacket } from '../server/mobile/protocol.mjs';
import { engineInUse, readinessReason, runtimeRouting } from '../src/lib/model-routing.js';
import { createFallbackRouter, routingFailure } from '../server/harness/fallback-router.mjs';
import { MEMBER_PROFILE_FIELDS } from '../src/lib/member-shaping.js';

// Contract 0.13 (ADR-0291): the phone changes a member's engine, model and
// reasoning effort; an engine that isn't ready hands over to a fallback and
// the phone is told which one answers and why.

// --- Pure rules -------------------------------------------------------------
assert.ok(MEMBER_PROFILE_FIELDS.includes('harness'), 'the engine is a revisioned profile field, so a stale window cannot overwrite it');
assert.equal(readinessReason('not-detected'), 'not-installed');
assert.equal(readinessReason('setup-required'), 'setup');
assert.equal(readinessReason('ready'), '');
assert.equal(readinessReason('checking'), '', 'a readiness probe in flight is not a reason to switch');

const catalog = [
  { id: 'autohand', vendor: 'Autohand AI', status: 'ready', isDefault: true, defaults: { model: '' } },
  { id: 'codex', vendor: 'OpenAI', status: 'not-detected', defaults: { model: '' } },
  { id: 'claude', vendor: 'Anthropic', status: 'ready', defaults: { model: 'sonnet' } },
  { id: 'acp:gemini', vendor: 'Google', status: 'ready', fetchOnUse: true, installed: false },
];
const codexMember = { harness: { id: 'codex', model: 'gpt-5-codex', effort: 'high' }, modelRouting: { fallbacks: [{ harness: { id: 'autohand' } }] } };
let using = engineInUse({ agent: codexMember, routing: codexMember.modelRouting, harnesses: catalog });
assert.equal(using.fallback, true, 'a primary that is not installed does not answer');
assert.equal(using.label, 'Autohand Code');
assert.equal(using.reason, 'not-installed');
assert.equal(using.retryAt, null, 'readiness has no retry time');
assert.equal(using.sentence, "Using Autohand Code while Codex isn't installed");
using = engineInUse({ agent: { ...codexMember, harness: { ...codexMember.harness, executablePath: '/opt/codex' } }, routing: codexMember.modelRouting, harnesses: catalog });
assert.equal(using.fallback, false, 'a member pinned to its own executable is not judged by the default path');
using = engineInUse({ agent: { ...codexMember, modelRouting: { fallbacks: [] } }, routing: { fallbacks: [] }, harnesses: catalog });
assert.equal(using.route, null);
assert.equal(using.sentence, "Codex isn't installed and no fallback can answer right now");
using = engineInUse({ agent: { harness: { id: 'claude' } }, routing: { fallbacks: [] }, harnesses: catalog });
assert.equal(using.fallback, false, 'a ready primary answers');

// The fallbacks a phone edit leaves: none → the desktop's automatic ones.
let routing = runtimeRouting({ fallbacks: [] }, { previous: { id: 'autohand' }, next: { id: 'claude' }, catalog });
assert.equal(routing.seeded, true);
assert.deepEqual(routing.modelRouting.fallbacks.map(route => route.harness.id), ['autohand'], 'one per other company, ready first-party engines only (codex is missing, gemini not fetched)');
routing = runtimeRouting({ fallbacks: [] }, { previous: { id: 'autohand' }, next: { id: 'autohand' }, catalog });
assert.deepEqual(routing.modelRouting.fallbacks.map(route => route.harness.id), ['claude'], 'never the primary’s own company');
// Switching onto the engine a fallback used swaps the old primary in.
routing = runtimeRouting({ fallbacks: [{ harness: { id: 'codex', model: 'gpt-5' } }, { harness: { id: 'claude' } }] }, { previous: { id: 'autohand', model: 'moa', effort: 'normal' }, next: { id: 'codex' }, catalog });
assert.equal(routing.swapped, true);
assert.deepEqual(routing.modelRouting.fallbacks.map(route => [route.harness.id, route.harness.model]), [['autohand', 'moa'], ['claude', '']]);
routing = runtimeRouting({ fallbacks: [{ harness: { id: 'codex' } }, { harness: { id: 'autohand' } }] }, { previous: { id: 'autohand' }, next: { id: 'codex' }, catalog });
assert.deepEqual(routing.modelRouting.fallbacks.map(route => route.harness.id), ['autohand'], 'the old primary already stands in: the duplicate goes');
routing = runtimeRouting({ fallbacks: [{ harness: { id: 'claude' } }] }, { previous: { id: 'autohand' }, next: { id: 'autohand', model: 'moa' }, catalog });
assert.deepEqual(routing.modelRouting.fallbacks.map(route => route.harness.id), ['claude'], 'a model change keeps the saved fallbacks');
assert.equal(routing.seeded, false);

// A model the engine refuses is a routing failure of its own.
for (const text of ["The model 'gpt-9' does not exist or you do not have access to it.", 'Unknown model: sonnet-9', 'model gpt-x is not supported when using Codex with a ChatGPT account', 'invalid model id']) {
  assert.equal(routingFailure(new Error(text))?.kind, 'model', text);
}
assert.equal(routingFailure(Object.assign(new Error('Rate limit exceeded'), { status: 429 }))?.kind, 'quota', 'quota stays quota');
assert.equal(routingFailure(new Error('Codex is not ready (not-detected).'))?.kind, 'startup');

// The router: a refused model tries the same engine on its default model first.
const directory = await mkdtemp(join(tmpdir(), 'squad-runtime-'));
try {
  const router = createFallbackRouter({ stateDir: directory, cooldownMs: 1000, firstResponseMs: 200 });
  const calls = [];
  const payload = { agentId: 'runtime-fixture', agent: { id: 'runtime-fixture', harness: { id: 'codex', model: 'gpt-9', effort: 'high' }, modelRouting: { fallbacks: [{ harness: { id: 'autohand' } }] } }, prompt: 'Hello' };
  const result = await router.execute(payload, { stream: { send() {} }, execute: async turn => {
    calls.push([turn._routeTarget.harness.id, turn.model, turn.effort]);
    if (turn.model === 'gpt-9') throw new Error("The model 'gpt-9' does not exist.");
    return { reply: 'Answered' };
  } });
  assert.deepEqual(calls, [['codex', 'gpt-9', 'high'], ['codex', '', 'high']], 'same engine, default model, before another company');
  assert.deepEqual(result.routing.used, { harness: 'codex', model: '' });
  assert.equal(result.routing.fallback, true);
  calls.length = 0;
  await router.execute(payload, { stream: { send() {} }, execute: async turn => { calls.push(turn._routeTarget.harness.id); if (turn._routeTarget.harness.id === 'codex') throw Object.assign(new Error('Codex is not ready (not-detected).'), { name: 'HarnessNotReadyError' }); return { reply: 'Autohand answered' }; } });
  assert.deepEqual(calls, ['autohand'], 'the refused model is cooling down; the default model too was tried; an engine that cannot start goes straight to the next');
} finally { await rm(directory, { recursive: true, force: true }); }

// --- Through the phone host ---------------------------------------------------
const { bridge, member } = await startMobileFixture();
try {
  const configured = await bridge.api('/api/mobile/config', 'PUT', { enabled: true, mode: 'local', endpoint: '', port: 0 });
  assert.equal(configured.success, true, configured.error);
  const created = await bridge.api('/api/mobile/pair', 'POST', {});
  const offer = JSON.parse(Buffer.from(new URL(created.data.link).searchParams.get('data'), 'base64url').toString());
  const endpoint = `http://127.0.0.1:${new URL(offer.endpoint).port}/v1/mobile`;
  const deviceID = randomUUID(), key = randomBytes(32), pairKey = Buffer.from(offer.secret, 'base64');
  async function request(command, parameters = {}, { pair = false } = {}) {
    const secret = pair ? pairKey : key;
    const packet = sealPacket({ issuedAt: Date.now() / 1000, command, parameters }, secret,
      { kind: pair ? 'pair' : 'device', computerID: offer.computerID, peerID: pair ? offer.pairingID : deviceID, requestID: randomUUID() }, 'request');
    const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(packet) });
    assert.equal(response.ok, true);
    return openPacket(await response.json(), secret, 'response');
  }
  await request('pair.claim', { deviceID, deviceName: 'Runtime check iPhone', deviceKey: key.toString('base64') }, { pair: true });
  const pending = (await bridge.api('/api/mobile/status')).data.pending;
  assert.equal((await bridge.api('/api/mobile/approve', 'POST', { pairingID: offer.pairingID, code: pending.code })).success, true);

  const snapshot = await request('snapshot');
  assert.ok(snapshot.data.capabilities.includes('runtime'), 'the host offers runtime edits');
  const engines = (await bridge.api('/api/harnesses')).data.harnesses;
  const ready = id => engines.find(row => row.id === id)?.status === 'ready';

  const first = await request('member.runtime', { memberID: member.id });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.data.harness, 'codex');
  assert.equal(first.data.label, 'Codex');
  assert.equal(first.data.canEdit, true);
  assert.deepEqual(first.data.fallbacks, []);
  assert.ok(first.data.engines.some(row => row.id === 'autohand' && row.label === 'Autohand Code' && typeof row.ready === 'boolean' && row.statusLabel), 'engines carry readiness');
  assert.deepEqual(first.data.engine, { primary: 'Codex' }, 'the pinned fixture engine answers');

  const models = await request('member.runtime.models', { memberID: member.id, harness: 'codex' });
  assert.equal(models.ok, true, JSON.stringify(models));
  assert.ok(Array.isArray(models.data.models) && Array.isArray(models.data.efforts));
  assert.equal(models.data.modelSelection, true);
  const acp = await request('member.runtime.models', { memberID: member.id, harness: 'pi' });
  assert.equal(acp.data.modelSelection, false, 'an ACP agent chooses its own model');
  assert.match(JSON.stringify(await request('member.runtime.models', { memberID: member.id, harness: 'nope' })), /knows/);

  const set = (fields) => request('member.runtime.set', { memberID: member.id, ...fields });
  assert.match(JSON.stringify(await set({ expectedRevision: first.data.revision, harness: 'nonsense' })), /engine this computer knows/, 'an unknown engine is refused, not mapped to Autohand');
  assert.match(JSON.stringify(await set({ expectedRevision: first.data.revision, harness: 'codex', model: 'no-such-model' })), /no-such-model|models/, 'a model the engine does not report is refused');
  assert.match(JSON.stringify(await set({ expectedRevision: first.data.revision, harness: 'codex', effort: 'turbo' })), /reasoning effort/, 'an effort the engine does not take is refused');
  assert.match(JSON.stringify(await set({ expectedRevision: first.data.revision, harness: 'pi', model: 'x' })), /chooses its own model|couldn't list its models/, 'and the reason says which');
  if (ready('codex')) {
    const effort = await set({ expectedRevision: first.data.revision, harness: 'codex', effort: 'high' });
    assert.equal(effort.ok, true, JSON.stringify(effort));
    assert.equal(effort.data.effort, 'high');
    assert.ok(effort.data.revision > first.data.revision, 'an engine edit bumps the profile revision');
    const saved = (await bridge.api(`/api/control-plane/members/${member.id}`)).data.harness;
    assert.equal(saved.executablePath, member.harness.executablePath, 'the same engine keeps its pinned executable');
    assert.equal(effort.data.fallbacksSeeded, true, 'a member with no fallbacks gets the automatic ones on its first phone edit');
    assert.ok(effort.data.fallbacks.length && !effort.data.fallbacks.some(row => row.harness === 'codex'), JSON.stringify(effort.data.fallbacks));
    first.data.revision = effort.data.revision;
  }

  const switched = await set({ expectedRevision: first.data.revision, harness: 'autohand' });
  assert.equal(switched.ok, true, JSON.stringify(switched));
  assert.equal(switched.data.harness, 'autohand');
  assert.equal(switched.data.model, '');
  assert.equal(switched.data.effort, '');
  assert.match(JSON.stringify(await set({ expectedRevision: first.data.revision, harness: 'codex' })), /changed/i, 'a stale revision is refused');
  const savedAgent = (await bridge.api('/api/channels')).data.agentChannelAccess[member.id].agent;
  assert.equal(savedAgent.harness.id, 'autohand');
  assert.equal(savedAgent.harness.executablePath, '', 'another engine starts without the old pinned executable');
  if (ready('codex')) {
    assert.ok(switched.data.fallbacks.some(row => row.harness === 'codex'), `the old primary stands in where the new one was: ${JSON.stringify(switched.data.fallbacks)}`);
  } else assert.equal(switched.data.fallbacksSeeded, switched.data.fallbacks.length > 0);
  assert.ok(!switched.data.fallbacks.some(row => row.harness === 'autohand'), 'never its own engine as a fallback');
  // An older desktop window writes its stale copy back: the newer engine stays.
  const stale = await bridge.api(`/api/members/${member.id}/channel-access`, 'PUT', { agent: member, profile: '', profilePatch: {} });
  assert.equal(stale.success, true, stale.error);
  assert.equal((await bridge.api('/api/channels')).data.agentChannelAccess[member.id].agent.harness.id, 'autohand', 'a stale window does not undo the phone’s engine');

  // An engine that is not ready: saved, and the phone hears who answers instead.
  const missing = engines.find(row => ['codex', 'claude'].includes(row.id) && row.status !== 'ready');
  if (missing) {
    const label = { codex: 'Codex', claude: 'Claude Code' }[missing.id];
    const moved = await set({ expectedRevision: switched.data.revision, harness: missing.id });
    assert.equal(moved.ok, true, JSON.stringify(moved));
    assert.equal(moved.data.engine.primary, label);
    assert.equal(moved.data.engine.fallback, true);
    assert.equal(moved.data.engine.reason, readinessReason(missing.status));
    assert.equal(moved.data.engine.retryAt, undefined);
    const row = (await request('snapshot')).data.members.find(item => item.id === member.id);
    assert.deepEqual(row.engine, moved.data.engine, 'the snapshot says the same');
    if (moved.data.fallbacks.length) assert.ok(row.engine.inUse, 'a ready fallback answers');
  }
  console.log(`PASS phone runtime editing (contract 0.13, ADR-0291): engines with readiness, models and efforts per engine, validated saves on the revisioned profile, automatic fallbacks for a member with none, swap on switch, stale window kept out, readiness fallback reported; model failure tries the engine default first.${missing ? '' : ' (No unready Codex/Claude here: the readiness case ran only as a pure check.)'}`);
} finally { await bridge.close(); }
