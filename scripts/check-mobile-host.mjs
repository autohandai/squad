import assert from 'node:assert/strict';
import { STAGES as STAGE_WORDS } from '../server/member-activity.mjs';
import { randomBytes, randomUUID } from 'node:crypto';
import { startMobileFixture } from './lib/mobile-fixture.mjs';
import { until } from './lib/reliability-browser.mjs';
import { sealPacket, openPacket } from '../server/mobile/protocol.mjs';
import { createRemoteRegistry } from '../server/remote/registry.mjs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { migrateSavedConfiguration } from '../server/mobile/controller.mjs';
import { join } from 'node:path';
import { QueueStore } from '../server/queues/store.mjs';
import { primaryRoute, routeKey } from '../src/lib/model-routing.js';

// A saved 0.1 exclusive mode upgrades to independent routes (ADR-0228).
assert.deepEqual(migrateSavedConfiguration({ enabled: true, mode: 'local', endpoint: '', port: 29323 }), { enabled: true, local: true, relay: true, tunnel: false, icloud: false, endpoint: '', port: 29323, relayUrl: '' }, 'a local pairing gains the relay without a new QR');
assert.deepEqual(migrateSavedConfiguration({ enabled: true, mode: 'relay', endpoint: '', port: 29323 }), { enabled: true, local: true, relay: true, tunnel: false, icloud: false, endpoint: '', port: 29323, relayUrl: '' }, 'a relay computer listens locally again so phones paired there reconnect');
assert.deepEqual(migrateSavedConfiguration({ enabled: false, mode: 'tunnel', endpoint: 'https://t.example.test', port: 4000 }), { enabled: false, local: false, relay: false, tunnel: true, icloud: false, endpoint: 'https://t.example.test', port: 4000, relayUrl: '' }, 'a user-operated tunnel stays exactly as chosen');
const current = { enabled: true, local: false, relay: true, tunnel: false, icloud: false, endpoint: '', port: 29323, relayUrl: '' };
assert.deepEqual(migrateSavedConfiguration(current), current, 'a saved choice of independent routes is kept as is');

const { bridge, member, announcementCalls } = await startMobileFixture({ announcements: [{ id: 'fixture-update', title: 'Fixture update', ctaUrl: 'javascript:alert(1)' }] });
try {
  const configured = await bridge.api('/api/mobile/config', 'PUT', { enabled: true, mode: 'local', endpoint: '', port: 0 });
  assert.equal(configured.success, true);
  // Keep the randomly selected fixture port across the host restart below.
  const port = Number(new URL(configured.data.endpoint).port);
  assert.equal((await bridge.api('/api/mobile/config', 'PUT', { enabled: true, mode: 'local', endpoint: '', port })).success, true);
  const created = await bridge.api('/api/mobile/pair', 'POST', {});
  assert.equal(created.success, true, created.error);
  const offer = JSON.parse(Buffer.from(new URL(created.data.link).searchParams.get('data'), 'base64url').toString());
  const endpoint = `http://127.0.0.1:${new URL(offer.endpoint).port}/v1/mobile`;
  const deviceID = randomUUID(), key = randomBytes(32), pairKey = Buffer.from(offer.secret, 'base64');
  async function request(command, parameters = {}, { pair = false, id = randomUUID() } = {}) {
    const secret = pair ? pairKey : key;
    const packet = sealPacket({ issuedAt: Date.now() / 1000, command, parameters }, secret,
      { kind: pair ? 'pair' : 'device', computerID: offer.computerID, peerID: pair ? offer.pairingID : deviceID, requestID: id }, 'request');
    const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(packet) });
    assert.equal(response.ok, true);
    return openPacket(await response.json(), secret, 'response');
  }
  await request('pair.claim', { deviceID, deviceName: 'Host integration iPhone', deviceKey: key.toString('base64') }, { pair: true });
  const pending = (await bridge.api('/api/mobile/status')).data.pending;
  assert.equal((await bridge.api('/api/mobile/approve', 'POST', { pairingID: offer.pairingID, code: pending.code })).success, true);
  const savedNote = { id: 'desktop-note', role: 'agent', status: 'complete', body: 'Folder added from Desktop.' };
  const write = await bridge.api('/api/owned/browser-state', 'PUT', {
    baseRevision: 0, messagesByAgent: { [member.id]: [savedNote] },
  });
  assert.equal(write.success, true, write.error);
  const opened = await request('conversation', { memberID: member.id, jobs: true });
  assert.equal(opened.data?.turns.find(turn => turn.id === savedNote.id)?.reply, savedNote.body,
    'a paired phone reads a standalone note from the owner’s saved desktop chat');
  const snapshot = await request('snapshot');
  assert.ok(snapshot.data.capabilities?.includes('delegate'), 'a paired phone must discover actual host delegation support');
  assert.ok(snapshot.data.capabilities.includes('tasks'));
  assert.ok(snapshot.data.account.id && snapshot.data.account.email);
  assert.equal('token' in snapshot.data.account, false);
  // Contract 0.8 (ADR-0276): every member carries the voice the desktop reads it with.
  assert.ok(snapshot.data.members.length && snapshot.data.members.every((row) => /^[a-z0-9]{2,6}$/.test(row.voice || '')), `members carry voices: ${JSON.stringify(snapshot.data.members.map((row) => row.voice))}`);
  // Contract 0.9 (ADR-0276): the phone changes a member's voice through the computer.
  assert.ok(snapshot.data.capabilities.includes('voices'), 'the host offers voice changes');
  const voiced = snapshot.data.members[0];
  const changed = await request('member.voice', { memberID: voiced.id, voice: 'Magnus' });
  assert.equal(changed.data?.voice, 'h013f', JSON.stringify(changed));
  assert.equal((await request('snapshot')).data.members.find((row) => row.id === voiced.id).voice, 'h013f', 'the snapshot carries the new voice');
  const unknownVoice = await request('member.voice', { memberID: voiced.id, voice: 'Siri' });
  assert.match(JSON.stringify(unknownVoice), /ten voices/, 'an unknown voice is refused');
  // Contract 0.10 (ADR-0279): the phone reads a member's profile and edits it
  // through the computer, revision-checked against the desktop's own edits.
  assert.ok(snapshot.data.capabilities.includes('profiles'), 'the host offers member profiles');
  const read = await request('member.profile', { memberID: voiced.id });
  assert.equal(read.ok, true, JSON.stringify(read));
  assert.equal(read.data.memberID, voiced.id); assert.equal(read.data.canEdit, true);
  assert.ok(Number.isInteger(read.data.revision) && read.data.limits.instructions > 0 && typeof read.data.harness === 'string');
  const edited = await request('member.update', { memberID: voiced.id, expectedRevision: read.data.revision, role: 'Phone-edited role', description: 'Edited on the phone.', instructions: 'Answer in short paragraphs.' });
  assert.equal(edited.ok, true, JSON.stringify(edited));
  assert.equal(edited.data.role, 'Phone-edited role'); assert.equal(edited.data.instructions, 'Answer in short paragraphs.');
  assert.ok(edited.data.revision > read.data.revision, 'the edit bumps the profile revision');
  const onComputer = (await bridge.api(`/api/control-plane/members/${encodeURIComponent(voiced.id)}`)).data;
  assert.equal(onComputer.role, 'Phone-edited role', 'the computer saved the phone’s edit');
  assert.equal((await request('snapshot')).data.members.find((row) => row.id === voiced.id).role, 'Phone-edited role', 'the snapshot carries the new role');
  const stale = await request('member.update', { memberID: voiced.id, expectedRevision: read.data.revision, role: 'Overwrites the newer edit' });
  assert.match(JSON.stringify(stale), /changed/i, 'an edit made against an older revision is refused');
  assert.match(JSON.stringify(await request('member.update', { memberID: voiced.id, expectedRevision: edited.data.revision, name: '   ' })), /needs a name/);
  assert.match(JSON.stringify(await request('member.update', { memberID: voiced.id, expectedRevision: edited.data.revision, avatar: '/x.png' })), /"ok":false/, 'only the profile fields are editable');
  assert.match(JSON.stringify(await request('member.update', { memberID: voiced.id, expectedRevision: edited.data.revision })), /Change a field/);
  // Contract 0.11 (ADR-0281): personality, skills and the avatar from the phone.
  assert.ok(snapshot.data.capabilities.includes('profileEdits'), 'the host offers avatar, personality and skill edits');
  // Contract 0.12 (ADR-0290): publishing to the marketplace from the phone.
  assert.ok(snapshot.data.capabilities.includes('publish'), 'the host offers publishing from the phone');
  assert.match(JSON.stringify(await request('marketplace.publish.context', { memberID: 'nobody-here' })), /no longer in this Squad/, 'publishing checks the member exists on this computer');
  // Contract 0.14 (ADR-0292): the phone's onboarding install id, linked on autohand.ai as the account signed in here.
  assert.ok(snapshot.data.capabilities.includes('onboardingLink'), 'the host offers linking onboarding answers');
  assert.equal((await request('onboarding.link', { installId: '../../x' })).ok, false, 'an install id is validated before it leaves the phone host');
  const linked = await request('onboarding.link', { installId: '3f9c2a7e-1b4d-4c8a-9e2f-7a6b5c4d3e2f' });
  assert.equal(linked.ok, true, JSON.stringify(linked));
  assert.deepEqual(linked.data, { linked: true });
  const linkCall = announcementCalls.find(call => call.url === '/api/squad/onboarding/link');
  assert.ok(linkCall, 'the computer called the site');
  assert.deepEqual(JSON.parse(linkCall.body), { installId: '3f9c2a7e-1b4d-4c8a-9e2f-7a6b5c4d3e2f' });
  assert.match(linkCall.authorization, /^Bearer \S+/, 'with the account credential, which never reaches the phone');
  assert.doesNotMatch(JSON.stringify(linked), new RegExp(linkCall.authorization.slice(7)));
  assert.deepEqual((await request('onboarding.link', { installId: '3f9c2a7e-1b4d-4c8a-9e2f-7a6b5c4d3e2f' })).data, { linked: true });
  assert.equal(announcementCalls.filter(call => call.url === '/api/squad/onboarding/link').length, 1, 'a confirmed link is not sent to the site again');
  const personal = await request('member.update', { memberID: voiced.id, expectedRevision: edited.data.revision, personality: 'Dry humour, short answers.' });
  assert.equal(personal.ok, true, JSON.stringify(personal));
  assert.equal(personal.data.personality, 'Dry humour, short answers.');
  assert.match((await bridge.api(`/api/control-plane/members/${encodeURIComponent(voiced.id)}`)).data.personality, /^# Personality\n\nRole: Phone-edited role\n\nDry humour, short answers\.$/, 'the computer saved the personality as its PERSONALITY.md');
  assert.ok(Array.isArray(personal.data.skillIDs) && personal.data.maxSkills === 32 && personal.data.limits.personality > 0);
  const catalog = await request('member.skills', { memberID: voiced.id, query: '' });
  assert.equal(catalog.ok, true, JSON.stringify(catalog));
  assert.ok(Array.isArray(catalog.data.skills) && typeof catalog.data.hasMore === 'boolean', 'the phone can list skills for the member');
  const cleared = await request('member.update', { memberID: voiced.id, expectedRevision: personal.data.revision, skills: [] });
  assert.equal(cleared.ok, true, JSON.stringify(cleared)); assert.deepEqual(cleared.data.skillIDs, []);
  assert.match(JSON.stringify(await request('member.update', { memberID: voiced.id, expectedRevision: cleared.data.revision, skills: Array.from({ length: 33 }, (_, i) => `s${i}`) })), /"ok":false/, 'at most 32 skills');
  const kea = await request('member.avatar.set', { memberID: voiced.id, bird: 'kea', expectedRevision: cleared.data.revision });
  assert.equal(kea.ok, true, JSON.stringify(kea));
  assert.equal(kea.data.avatar, '/avatars/birds/kea.webp', 'the phone chose the kea');
  assert.ok(kea.data.revision > cleared.data.revision, 'an avatar change bumps the revision');
  assert.equal((await request('member.profile', { memberID: voiced.id })).data.avatar, '/avatars/birds/kea.webp', 'the profile reads the new avatar back');
  assert.match(JSON.stringify(await request('member.avatar.set', { memberID: voiced.id, bird: 'kea', expectedRevision: cleared.data.revision })), /changed/i, 'a stale avatar change is refused');
  assert.match(JSON.stringify(await request('member.avatar.set', { memberID: voiced.id, bird: 'dragon', expectedRevision: kea.data.revision })), /birds/, 'only cast birds');
  assert.match(JSON.stringify(await request('member.avatar.set', { memberID: voiced.id, bird: 'https://x', expectedRevision: kea.data.revision })), /"ok":false/, 'never a URL');
  // Contract 0.7 (ADR-0272): the phone draws members in the computer's avatar style.
  assert.equal(snapshot.data.appearance?.avatarStyle, 'flat', 'the snapshot carries the default avatar style');
  assert.equal((await bridge.api('/api/system/settings', 'PUT', { avatarStyle: 'clay' })).success, true);
  assert.equal((await request('snapshot')).data.appearance?.avatarStyle, 'clay', 'a changed style reaches the phone');
  // Routes (ADR-0228): advertised only inside the device's encrypted reply,
  // naming what this computer serves now. The legacy `{mode}` request above
  // asked for exactly one route, so no relay is advertised or started.
  assert.equal(offer.routes, undefined, 'a single-route QR adds no extra routes');
  assert.deepEqual(snapshot.data.routes.map(route => route.kind), ['local']);
  assert.equal(snapshot.data.routes[0].endpoint, offer.endpoint);
  const routesConfig = await bridge.api('/api/mobile/config', 'PUT', { enabled: true, local: true, relay: false, tunnel: true, endpoint: 'https://phone-tunnel.example.test', port });
  assert.equal(routesConfig.success, true, routesConfig.error);
  assert.deepEqual(routesConfig.data.config, { enabled: true, local: true, relay: false, tunnel: true, icloud: false, endpoint: 'https://phone-tunnel.example.test', port, relayUrl: '' });
  // ADR-0282: a relay of one's own must be HTTPS; a PUT that doesn't mention it keeps the chosen one.
  assert.match(JSON.stringify(await bridge.api('/api/mobile/config', 'PUT', { ...routesConfig.data.config, relayUrl: 'http://relay.example.test' })), /HTTPS address/);
  assert.equal((await bridge.api('/api/mobile/status')).data.relay.name, 'Squad relay by Autohand', 'the default relay is Autohand’s, by name');
  assert.deepEqual((await request('snapshot')).data.routes, [{ kind: 'local', endpoint: offer.endpoint }, { kind: 'tunnel', endpoint: 'https://phone-tunnel.example.test' }], 'local and a user-operated tunnel serve at once');
  assert.equal((await bridge.api('/api/mobile/config', 'PUT', { enabled: true, local: false, relay: false, tunnel: false, endpoint: '', port })).success, false, 'connections on need at least one route');
  assert.equal((await bridge.api('/api/mobile/config', 'PUT', { enabled: true, local: true, relay: false, tunnel: false, endpoint: '', port })).success, true);
  // Which engine answers (ADR-0222): the saved primary while healthy; while it
  // cools down, the reason, retry time and the fallback answering instead.
  const engineOf = async () => (await request('snapshot')).data.members.find(row => row.id === member.id).engine;
  assert.deepEqual(await engineOf(), { primary: 'Codex' }, 'a healthy member reports only its primary engine');
  const findState = async directory => { for (const entry of await readdir(directory, { withFileTypes: true })) { const path = join(directory, entry.name); if (entry.isFile() && entry.name === 'mobile-devices.json') return directory; if (entry.isDirectory() && !['node_modules', '.git'].includes(entry.name)) { const found = await findState(path).catch(() => null); if (found) return found; } } return null; };
  // The phone host keeps devices in <dataset>/state/mobile/<id>; the router's
  // health file lives in <dataset>/state.
  const mobileDir = await findState(bridge.directory); assert.ok(mobileDir, 'phone host state found');
  const stateDir = mobileDir.slice(0, mobileDir.lastIndexOf('/state/') + '/state'.length);
  const until5 = Date.now() + 5 * 60_000;
  await writeFile(join(stateDir, 'model-routing-health.json'), JSON.stringify({ version: 1, members: { [member.id]: { routes: { [routeKey(primaryRoute({ agent: member }))]: { blockedUntil: until5, reason: 'quota' } }, updatedAt: Date.now() } } }));
  let engine = await engineOf();
  assert.equal(engine.primary, 'Codex'); assert.equal(engine.reason, 'quota'); assert.equal(engine.inUse, null, 'no fallback configured: nothing answers instead');
  assert.equal(Date.parse(engine.retryAt), until5);
  // A fallback answers only when this computer has it ready (ADR-0291, as the
  // desktop's header); which engines are ready depends on the machine.
  const engineCatalog = (await bridge.api("/api/harnesses")).data.harnesses;
  const standIn = ['autohand', 'claude'].find(id => engineCatalog.find(row => row.id === id)?.status === 'ready');
  const withFallback = await bridge.api(`/api/members/${member.id}/channel-access`, 'PUT', { agent: { ...member, modelRouting: { fallbacks: [{ harness: { id: standIn || 'claude', model: '', effort: '' } }], allowAgentChanges: false } }, profile: '', profilePatch: {} });
  assert.equal(withFallback.success, true, withFallback.error);
  engine = await engineOf();
  assert.equal(engine.inUse, standIn ? { autohand: 'Autohand Code', claude: 'Claude Code' }[standIn] : null, 'the phone hears which fallback is answering');
  assert.equal(engine.fallback, true);
  await bridge.api(`/api/members/${member.id}/model-routing/reset`, 'POST', {});
  assert.deepEqual(await engineOf(), { primary: 'Codex' }, 'Switch back returns the phone to the primary');
  const news = await request('announcements', { appVersion: '0.2.0' });
  assert.equal(news.ok, true, news.error);
  assert.equal(news.data.announcements[0].ctaUrl, '', 'phone announcements keep desktop URL sanitization');
  const targeted = new URL(announcementCalls.at(-1).url, 'http://fixture.test');
  assert.equal(targeted.searchParams.get('platform'), 'ios');
  assert.equal(targeted.searchParams.get('appVersion'), '0.2.0');
  assert.equal((await request('announcement.act', { id: 'fixture-update', action: 'seen', step: 2 })).data.ok, true);
  assert.equal(JSON.parse(announcementCalls.at(-1).body).lastStep, 2);
  const parameters = { memberID: member.id, title: 'Check mobile delegation', detail: 'Use the same persisted task and member queue as Squad MCP.' }, id = randomUUID();
  const assigned = await request('delegate', parameters, { id });
  assert.equal(assigned.ok, true, assigned.error);
  assert.ok(assigned.data.taskID);
  assert.equal(assigned.data.assignee, member.id);
  assert.equal((await request('delegate', parameters, { id })).data.taskID, assigned.data.taskID);
  assert.equal((await request('delegate', { ...parameters, title: 'Different task' }, { id })).ok, false);
  await until(async () => (await request('tasks')).data?.tasks.find(task => task.id === assigned.data.taskID)?.status === 'completed', 'the delegated task completes through the real queue');
  // The turn that ran it is what a lock screen would have followed (contract 0.19, ADR-0329).
  assert.ok(snapshot.data.capabilities.includes('activity'), 'the host reports what members are doing');
  const worked = (await request('snapshot')).data.members.find(row => row.id === member.id).activity;
  assert.equal(worked?.state, 'done', `the finished turn is reported as done: ${JSON.stringify(worked)}`);
  assert.ok(STAGE_WORDS.includes(worked.stage) && Date.parse(worked.endedAt) >= Date.parse(worked.startedAt) && worked.asked === true, `this phone delegated it: ${JSON.stringify(worked)}`);
  const tasks = (await request('tasks')).data.tasks;
  assert.equal(tasks.filter(task => task.id === assigned.data.taskID).length, 1);
  assert.equal((await bridge.api('/api/work')).data.tasks.find(task => task.id === assigned.data.taskID).status, 'done');
  assert.equal((await request('computer.grant')).ok, false);
  // An installed 0.1 file with an exclusive mode is migrated on start and
  // rewritten; paired phones keep working (tunnel listens on loopback).
  await writeFile(join(mobileDir, 'config.json'), JSON.stringify({ enabled: true, mode: 'tunnel', endpoint: 'https://phone-tunnel.example.test', port }));
  await bridge.restart();
  const migrated = (await bridge.api('/api/mobile/status')).data;
  assert.deepEqual(migrated.config, { enabled: true, local: false, relay: false, tunnel: true, icloud: false, endpoint: 'https://phone-tunnel.example.test', port, relayUrl: '' });
  assert.equal('mode' in JSON.parse(await readFile(join(mobileDir, 'config.json'), 'utf8')), false, 'the migrated choice is saved');
  assert.deepEqual((await request('snapshot')).data.routes, [{ kind: 'tunnel', endpoint: 'https://phone-tunnel.example.test' }]);
  const retry = await request('delegate', parameters, { id });
  assert.equal(retry.ok, true, retry.error);
  assert.equal(retry.data.taskID, assigned.data.taskID, 'task receipts survive a host restart');
  assert.equal((await bridge.api('/api/work')).data.tasks.length, 1);
  // The member's bird reaches the phone as the menu bar's file URL
  // (ADR-0243); an uploaded picture travels only as a key, its bytes through
  // the `avatar` command (ADR-0252, scripts/check-mobile-cards.mjs).
  await bridge.api('/api/status/snapshot', 'POST', { members: [{ id: member.id, name: 'Eva', avatar: '/avatars/birds/kea.webp' }] });
  assert.equal((await request('snapshot')).data.members.find(row => row.id === member.id).avatar, '/avatars/birds/kea.webp');
  // The registered profile is authoritative over the status snapshot.
  const uploaded = await bridge.api(`/api/members/${member.id}/channel-access`, 'PUT', {
    agent: { ...member, avatar: 'data:image/png;base64,AAAA' }, changed: ['avatar'],
  });
  assert.ok(uploaded.success, uploaded.error);
  assert.match((await request('snapshot')).data.members.find(row => row.id === member.id).avatar, /^picture:[a-f0-9]{24}$/);
  // A paused queue keeps a phone's messages without running them, so the
  // phone is told why and can let them go (contract 0.16, ADR-0300).
  assert.ok((await request('snapshot')).data.capabilities.includes('queues'));
  assert.equal((await request('conversation', { memberID: member.id })).data.queue, undefined, 'nothing is said about a queue that runs');
  await bridge.api(`/api/queues/${member.id}/pause`, 'POST', {});
  const pausedQueue = (await request('conversation', { memberID: member.id })).data.queue;
  assert.equal(pausedQueue?.paused, true, 'a paused queue is reported');
  assert.equal(pausedQueue.reason, 'Paused by you.');
  assert.equal(typeof pausedQueue.waiting, 'number');
  assert.deepEqual((await request('queue.resume', { memberID: member.id })).data, { memberID: member.id, paused: false });
  assert.equal((await bridge.api(`/api/queues/${member.id}`)).data.paused, false);

  // Restore a queued receipt while the private test host is stopped.
  const folder = bridge.dataRoot;
  const olderReceipt = randomUUID();
  await bridge.restart(async () => {
    const store = new QueueStore({ squadStateDir: folder });
    await store.enqueue({ agentId: member.id, workspace: member.workspace, text: 'Earlier work', clientRequestId: `mobile_${deviceID}_${olderReceipt}` });
  });
  const current = (await request('member.profile', { memberID: member.id })).data;
  assert.equal((await request('member.update', { memberID: member.id, expectedRevision: current.revision, personality: 'Speak in short ship logs.' })).ok, true);
  const conversation = async () => (await request('conversation', { memberID: member.id, jobs: true })).data.turns;
  const send = (text, id) => request('message', { memberID: member.id, text }, { id });
  const sentID = randomUUID();
  const sent = await send('WAIT_FOR_PHONE CHECK_PHONE_VOICE', sentID);
  assert.equal(sent.ok, true, sent.error);
  const turn = (turns, receipt) => turns.find(row => row.id === `queue-${receipt.data.messageID}`);
  await until(async () => turn(await conversation(), sent)?.status === 'running', 'fresh phone send starts after restart with older work held');
  const next = await send('CHECK_PHONE_VOICE', randomUUID());
  assert.equal(turn(await conversation(), next)?.status, 'queued');
  await writeFile(join(bridge.directory, 'phone-turn-release'), '');
  await until(async () => turn(await conversation(), next)?.status === 'complete', 'next phone message completes automatically');
  const finished = await conversation();
  assert.equal(turn(finished, sent).reply, 'Ship log.');
  assert.equal(turn(finished, next).reply, 'Ship log.', 'the resumed engine sees the current member personality');
  assert.equal(finished.find(t => t.prompt === 'Earlier work')?.status, 'queued', 'old work never replayed');
  assert.equal((await send('WAIT_FOR_PHONE CHECK_PHONE_VOICE', sentID)).data.messageID, sent.data.messageID);
  const peer = { ...member, id: 'fixture-peer', name: 'Mika', profileFiles: [{ section: 'persona', content: 'Speak in numbered field notes.', source: 'manual' }] };
  assert.equal((await bridge.api(`/api/members/${peer.id}/channel-access`, 'PUT', { agent: peer, profile: '', profilePatch: {} })).success, true);
  const other = await request('message', { memberID: peer.id, text: 'CHECK_PHONE_VOICE' });
  assert.equal(other.ok, true, other.error);
  await until(async () => (await request('conversation', { memberID: peer.id })).data.turns.some(t => t.reply === 'Field note.'), 'same prompt has the other member’s own voice');
  await bridge.api(`/api/queues/${member.id}/stop`, 'POST', {});
  const afterStop = await send('CHECK_PHONE_VOICE', randomUUID());
  assert.notEqual(afterStop.data.status, 'queued', 'a fresh paired DM can start after Stop while the old backlog stays held');
  await until(async () => turn(await conversation(), afterStop)?.status === 'complete', 'new request finishes after Stop');
  assert.equal((await conversation()).find(t => t.prompt === 'Earlier work')?.status, 'queued');
  const access = (await bridge.api(`/api/control-plane/members/${peer.id}`)).data;
  await bridge.api(`/api/control-plane/members/${peer.id}`, 'PATCH', { expectedRevision: access.revision, permissions: { level: 'act_on_its_own' } });
  const shared = join(member.workspace, '..', 'Shared files');
  await mkdir(shared);
  const quoted = 'The copied log also mentions "~/Unrelated files".';
  await mkdir(join(member.workspace, '..', 'Unrelated files'));
  const typed = await request('message', { memberID: peer.id, text: 'Please use "~/Shared files". ' + quoted, typed: { pasted: [quoted] } });
  assert.equal(typed.ok, true);
  await until(async () => (await bridge.api(`/api/control-plane/members/${peer.id}`)).data.projects.some(project => project.path === shared), 'a typed phone folder reaches the shared member profile');
  assert.ok(!(await bridge.api(`/api/control-plane/members/${peer.id}`)).data.projects.some(project => project.path.endsWith('Unrelated files')), 'a pasted log cannot add its folders');
  const paused = await bridge.api(`/api/queues/${member.id}/pause`, 'POST', {});
  assert.equal(paused.success, true);
  const held = await send('Leave this message paused', randomUUID());
  assert.equal(turn(await conversation(), held)?.status, 'queued');
  await bridge.restart();
  assert.equal((await bridge.api(`/api/queues/${member.id}`)).data.pauseReason, 'Paused by you.');
  const queueSizeBeforeRemote = (await bridge.api(`/api/queues/${member.id}`)).data.items.length;
  const remotes = createRemoteRegistry({ squadStateDir: bridge.dataRoot });
  await remotes.set(member.id, { url: 'https://another-computer.example.test', token: 'fixture-no-server', label: 'Separate computer', workspace: '/remote/project' });
  assert.equal((await request('snapshot')).data.members.find(row => row.id === member.id).executionMode, 'remoteComputer');
  const refused = await request('message', { memberID: member.id, text: 'Never execute on the wrong computer.' });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /another computer/);
  assert.equal((await request('delegate', { ...parameters, title: 'Never delegate on the wrong computer.' })).ok, false);
  assert.equal((await bridge.api(`/api/queues/${member.id}`)).data.items.length, queueSizeBeforeRemote, 'remote-assigned work must not enter the local queue');
  console.log('PASS phone host contract: migrate a 0.1 exclusive mode, serve local + tunnel at once and advertise only live routes in the encrypted snapshot, discover capabilities/account, report the engine answering (primary, cooling reason, fallback in use, switch back), persist one canonical MCP task, run through the real queue, deduplicate across host restart, refuse OS-grant commands. Offline fixture engine only.');
} finally { await bridge.close(); }
