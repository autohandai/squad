// Phone refresh bytes and round trips, measured (ADR-0320; squad-mobile ADR-0040).
//
//   cd services/squad-api && node scripts/bench-mobile-sync.mjs [out.json]
//   SQUAD_MOBILE_PROJECT=~/…/squad-mobile …   also runs the Swift MobileClient timings
//   BENCH_SESSION_SECONDS=60 BENCH_POLLS=40 …   tune the run
//
// A real Squad bridge (isolated home, fixture identity) with a realistic squad
// — 30 members, three group chats of 60 messages, one 30-turn chat with long
// replies and one turn for everyone else — serves a paired "phone" on the
// local network and through the Squad API relay running locally in
// Miniflare. Nothing is deployed and nothing leaves this computer.
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmod, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { openPacket, sealPacket } from '../../../server/mobile/protocol.mjs';
import { startMobileFixture } from '../../../scripts/lib/mobile-fixture.mjs';
import { createMobileAdapter } from '../../../server/mobile/adapter.mjs';

const out = process.argv[2] || '';
const SESSION_SECONDS = Number(process.env.BENCH_SESSION_SECONDS || 60);
const POLLS = Number(process.env.BENCH_POLLS || 40);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const percentile = (values, p) => { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.min(sorted.length - 1, Math.round(p * (sorted.length - 1)))]; };
const kb = bytes => `${(bytes / 1024).toFixed(1)} KB`;
const results = { squad: {}, bytes: [], session: [], timings: [], swift: null };

// The Squad API, locally (the same setup as test/mobile-relay.test.ts).
const apiName = 'squad-mobile-sync-bench';
const bundle = await build({ entryPoints: ['src/index.ts'], bundle: true, write: false, format: 'esm', platform: 'browser', target: 'es2024', external: ['cloudflare:workers'] });
const runtime = new Miniflare(convertV4MiniflareOptions({ workers: [{ name: apiName, modules: true, script: bundle.outputFiles[0].text,
  compatibilityDate: '2026-10-27', d1Databases: ['DB'], r2Buckets: ['MEMORY', 'RELEASES'],
  durableObjects: { MOBILE_RELAYS: { className: 'MobileRelay', useSQLite: true } },
  bindings: { IDENTITY_ORIGIN: 'https://api.autohand.ai', WEB_ORIGIN: 'https://squad.example.test', RELEASE_PUBLISHER_TOKEN: 'fixture-not-for-relay-authority' },
  outboundService: 'relay-identity-fixture',
}, { name: 'relay-identity-fixture', modules: true, compatibilityDate: '2026-10-27', script: `export default {fetch(request) {
  const value=request.headers.get('authorization');
  const who=value==='Bearer fixture-only-no-provider'?'fixture-owner':value?.replace('Bearer identity-','');
  if(!['alice','bob','fixture-owner'].includes(who))return Response.json({success:false},{status:401});
  return Response.json({success:true,profile:{id:who,email:who+'@example.test',name:who,status:'active'}});
}}` }] }));
const db = await runtime.getD1Database('DB', apiName);
for (const name of (await readdir('migrations')).filter(name => name.endsWith('.sql')).sort()) {
  const migration = await readFile(`migrations/${name}`, 'utf8');
  await db.batch(migration.split(';').filter(sql => sql.trim()).map(sql => db.prepare(sql)));
}
const fixture = await startMobileFixture({ relayApiUrl: (await runtime.ready).origin });
const { bridge } = fixture;
try {
  // An engine whose replies read like real ones: a few paragraphs and a list.
  const engine = join(bridge.directory, 'bench-engine');
  await writeFile(engine, `#!${process.execPath}
const args=process.argv.slice(2);if(args[0]==='--version'){console.log('codex 1.0.0');process.exit(0)}if(args[0]==='login'){console.log('Logged in using fixture');process.exit(0)}
const prompt=args.join(' ').slice(-80);
const para=n=>'Here is what I found while looking at '+prompt.replace(/[^a-z0-9 ]/gi,'')+'. The build passes locally, but the integration suite still flakes on the payment step when the sandbox is slow, so I added a retry with a clear log line and kept the timeout where it was. ('+n+')';
const text=[para(1),'','- Checked the failing job and its last three runs','- Reproduced the timeout with a slowed sandbox','- Added the retry and a test that proves it stops after two attempts','',para(2),'',para(3)].join('\\n');
console.log(JSON.stringify({type:'thread.started',thread_id:'bench-'+Date.now()}));
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}));
console.log(JSON.stringify({type:'turn.completed'}));
`);
  await chmod(engine, 0o755);
  const workspace = fixture.member.workspace;
  const names = ['Ada', 'Ben', 'Cleo', 'Dev', 'Esme', 'Finn', 'Gus', 'Hana', 'Iris', 'Jude', 'Kai', 'Lena', 'Milo', 'Nia', 'Omar', 'Pia', 'Quin', 'Rosa', 'Sami', 'Tess', 'Uma', 'Vik', 'Wren', 'Xavi', 'Yara', 'Zed', 'Alba', 'Bo', 'Cy'];
  const roles = ['Frontend Developer', 'Backend Developer', 'QA Engineer', 'Product Designer', 'Data Analyst', 'DevOps Engineer'];
  const members = [fixture.member.id];
  for (const [index, name] of names.entries()) {
    const id = `bench-${name.toLowerCase()}`;
    const agent = { id, name, role: roles[index % roles.length], status: 'online', workspace, projects: [{ path: workspace }],
      harness: { id: 'codex', executablePath: engine }, permissions: { permissionMode: 'restricted' }, memory: [], avatar: '/avatars/birds/kea.webp' };
    const saved = await bridge.api(`/api/members/${id}/channel-access`, 'PUT', { agent, profile: '', profilePatch: {} });
    if (!saved.success) throw Error(saved.error);
    members.push(id);
  }
  // The long chat runs on the same long-reply engine.
  await bridge.api(`/api/members/${fixture.member.id}/channel-access`, 'PUT', { agent: { ...fixture.member, harness: { id: 'codex', executablePath: engine } }, profile: '', profilePatch: {} });
  const groups = [];
  for (const [index, name] of ['Launch crew', 'Platform', 'Design review'].entries()) {
    const created = await bridge.api('/api/group-chats', 'POST', { name, memberIds: members.slice(index * 8, index * 8 + 8), requestId: `bench-${index}` });
    if (!created.success) throw Error(created.error);
    groups.push(created.data.id);
    const messages = Array.from({ length: 60 }, (_, line) => {
      const person = line % 4 === 0, at = new Date(Date.now() - (60 - line) * 60_000).toISOString();
      return { id: `bench-${index}-${line}`, role: person ? 'user' : 'agent', ...(person ? {} : { agentId: members[index * 8 + (line % 8)] }), authorName: person ? 'You' : names[(index * 8 + line) % names.length],
        body: `${person ? 'Can you check' : 'I checked'} the ${['release notes', 'migration', 'onboarding copy', 'billing page'][line % 4]} (${line}). ${'The details are in the linked doc, with the numbers from this morning and the two open questions. '.repeat(1 + (line % 4))}`,
        status: 'complete', createdAt: at, updatedAt: at };
    });
    const synced = await bridge.api('/api/channels/sync', 'PUT', { messages: { [created.data.id]: messages } });
    if (!synced.success) throw Error(synced.error);
  }

  // Pair a phone on the local network with the relay on, as Squad does.
  const configured = await bridge.api('/api/mobile/config', 'PUT', { enabled: true, local: true, relay: true, tunnel: false, endpoint: '', port: 0 });
  if (!configured.success || !configured.data.listening) throw Error(configured.error || configured.data.error);
  const offered = await bridge.api('/api/mobile/pair', 'POST', {});
  const offer = JSON.parse(Buffer.from(new URL(offered.data.link).searchParams.get('data'), 'base64url').toString());
  const localRoute = configured.data.routes.find(route => route.kind === 'local');
  const local = { kind: 'local', endpoint: `http://127.0.0.1:${new URL(localRoute.endpoint).port}` };
  const deviceID = randomUUID(), key = randomBytes(32);
  async function request(route, command, parameters = {}, { pair = false, id = randomUUID() } = {}) {
    const secret = pair ? Buffer.from(offer.secret, 'base64') : key;
    const packet = sealPacket({ issuedAt: Date.now() / 1000, command, parameters }, secret, { kind: pair ? 'pair' : 'device', computerID: offer.computerID, peerID: pair ? offer.pairingID : deviceID, requestID: id }, 'request');
    const body = JSON.stringify(route.relayToken ? { relayToken: route.relayToken, packet } : packet);
    const started = performance.now();
    const response = await fetch(`${route.endpoint}/v1/mobile`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    const text = await response.text(), ms = performance.now() - started;
    if (response.status !== 200) throw Error(`${command} answered ${response.status}: ${text}`);
    const reply = openPacket(JSON.parse(text), secret, 'response');
    if (!reply.ok) throw Error(`${command}: ${reply.error}`);
    return { data: reply.data, sent: Buffer.byteLength(body), received: Buffer.byteLength(text), ms };
  }
  const claim = offer.relayToken ? { kind: 'relay', endpoint: offer.endpoint, relayToken: offer.relayToken } : local;
  await request(claim, 'pair.claim', { deviceID, deviceName: 'Bench iPhone', deviceKey: key.toString('base64') }, { pair: true });
  const pending = (await bridge.api('/api/mobile/status')).data.pending;
  if (!(await bridge.api('/api/mobile/approve', 'POST', { pairingID: pending.pairingID, code: pending.code })).success) throw Error('approval failed');
  let relay;
  for (let attempt = 0; attempt < 100 && !relay; attempt++) {
    relay = (await request(local, 'snapshot')).data.routes?.find(route => route.kind === 'relay' && route.relayToken);
    if (!relay) await pause(100);
  }
  if (!relay) throw Error('The relay route never reached the phone.');

  // Seed the chats: 30 turns for one member, one for everyone else.
  const long = fixture.member.id;
  // The conversation is a window of the newest 30 turns; wait for the newest to finish.
  const waitDone = async (memberID, count, prompt = '') => {
    for (let attempt = 0; attempt < 1200; attempt++) {
      const turns = (await request(local, 'conversation', { memberID })).data.turns;
      if (turns.length >= Math.min(count, 30) && turns.every(turn => turn.status === 'complete') && (!prompt || turns.at(-1)?.prompt === prompt)) return turns;
      await pause(250);
    }
    throw Error(`${memberID} did not finish ${count} turns`);
  };
  for (let turn = 0; turn < 30; turn++) await request(local, 'message', { memberID: long, text: `Turn ${turn}: look at the flaky checkout test and tell me what you would change.` });
  await waitDone(long, 30);
  // One at a time: the computer holds at most 16 phone requests in line.
  for (const memberID of members.slice(1)) await request(local, 'message', { memberID, text: 'Morning: what is on your plate today?' });
  for (const memberID of members.slice(1)) await waitDone(memberID, 1);
  const snapshot = (await request(local, 'snapshot')).data;
  results.squad = { members: snapshot.members.length, groups: snapshot.groups.length, groupMessages: 60, longChatTurns: (await request(local, 'conversation', { memberID: long })).data.turns.length };
  console.log(`Squad: ${results.squad.members} members, ${results.squad.groups} groups of 60 messages, a ${results.squad.longChatTurns}-turn chat.`);

  // Where a refresh spends its time on the computer: every bridge call the
  // phone adapter makes, timed (BENCH_ONLY=profile stops after this).
  {
    const realFetch = globalThis.fetch, calls = [];
    globalThis.fetch = async (url, init) => {
      const started = performance.now();
      try { return await realFetch(url, init); }
      finally { calls.push({ path: new URL(url).pathname.replace(/\/(bench-[a-z]+|fixture-eva|group-[^/]+)(?=\/|$)/g, '/:id'), ms: performance.now() - started }); }
    };
    const adapter = createMobileAdapter({ origin: bridge.origin, computerID: 'bench', version: '0.0.0', rootDir: '', cards: null });
    const profile = {};
    for (const [command, parameters] of [['snapshot', {}], ['conversation', { memberID: long }], ['group.conversation', { groupID: groups[0] }]]) {
      calls.length = 0;
      const started = performance.now();
      await adapter.execute(command, parameters, { deviceID: 'bench', requestID: randomUUID() });
      const total = performance.now() - started, byPath = {};
      for (const call of calls) { const row = byPath[call.path] ||= { count: 0, ms: 0, max: 0 }; row.count++; row.ms += call.ms; row.max = Math.max(row.max, call.ms); }
      profile[command] = { totalMs: total, bridgeCalls: calls.length, byPath };
      console.log(`  profile ${command}: ${total.toFixed(0)} ms, ${calls.length} bridge calls`);
      for (const [path, row] of Object.entries(byPath).sort((a, b) => b[1].ms - a[1].ms).slice(0, 8)) console.log(`    ${path.padEnd(48)} ×${row.count}  sum ${row.ms.toFixed(0)} ms  max ${row.max.toFixed(0)} ms`);
    }
    globalThis.fetch = realFetch;
    results.profile = profile;
    if (process.env.BENCH_ONLY === 'profile') { if (out) await writeFile(out, JSON.stringify(results, null, 2)); throw Object.assign(Error('profile only'), { done: true }); }
  }

  // 1. Bytes per refresh: an older phone (no since), a first sync, nothing changed, and one change.
  const commands = [['snapshot', {}], ['inbox', {}], ['conversation', { memberID: long }], ['group.conversation', { groupID: groups[0] }], ['announcements', { appVersion: '0.3.0' }]];
  const etags = {};
  // A computer before 0.15 (for an interleaved before run) gets no `since`.
  const syncs = snapshot.capabilities.includes('sync');
  for (const route of syncs ? [local, relay] : []) {
    for (const [command, parameters] of commands) {
      const old = await request(route, command, parameters);
      const first = await request(route, command, { ...parameters, since: '' });
      const same = await request(route, command, { ...parameters, since: first.data.sync?.etag ?? '' });
      etags[`${route.kind}:${command}`] = same.data.sync?.etag;
      results.bytes.push({ route: route.kind, command, case: 'nothing changed', before: old.received, after: same.received, sent: same.sent, firstSync: first.received });
    }
  }
  // One new turn lands in the long chat, one line in a group.
  await request(local, 'message', { memberID: long, text: 'One more: can you summarise where we landed?' });
  await waitDone(long, 31, 'One more: can you summarise where we landed?');
  const at = new Date().toISOString();
  await bridge.api('/api/channels/sync', 'PUT', { messages: { [groups[0]]: [{ id: `bench-new-${randomUUID()}`, role: 'user', body: 'Thanks all, shipping at four.', authorName: 'You', status: 'complete', createdAt: at, updatedAt: at }] } });
  for (const route of syncs ? [local, relay] : []) {
    for (const [command, parameters] of commands) {
      const old = await request(route, command, parameters);
      const changed = await request(route, command, { ...parameters, since: etags[`${route.kind}:${command}`] ?? '' });
      const kind = changed.data.sync?.unchanged ? 'unchanged' : changed.data.sync?.base ? 'delta' : 'whole';
      results.bytes.push({ route: route.kind, command, case: `after one new turn and group line (${kind})`, before: old.received, after: changed.received, sent: changed.sent });
    }
  }
  console.log('\nBytes the phone receives per refresh (encrypted packet, HTTP body):');
  for (const row of results.bytes) console.log(`  ${row.route.padEnd(5)} ${row.command.padEnd(18)} ${row.case.padEnd(48)} before ${kb(row.before).padStart(9)}  after ${kb(row.after).padStart(9)}`);

  // 2. A minute with a chat open, at the app's own cadence, while a reply lands.
  async function session(synced) {
    const held = {}, totals = { sent: 0, received: 0, requests: 0 };
    const call = async (command, parameters) => {
      const key = `${command}:${JSON.stringify(parameters)}`;
      const result = await request(local, command, synced ? { ...parameters, since: held[key] ?? '' } : parameters);
      if (synced && result.data.sync) held[key] = result.data.sync.etag;
      totals.sent += result.sent; totals.received += result.received; totals.requests++;
    };
    // The same calls in the same order each run, one second apart: chat
    // every 3 s, Home and news every 8 s, Inbox every 30 s, one message at 10 s.
    const started = Date.now();
    for (let second = 0; second < SESSION_SECONDS; second++) {
      if (second === 10) await request(local, 'message', { memberID: long, text: `Session ${synced ? 'sync' : 'old'}: anything new on the flaky test?` });
      if (second % 3 === 0) await call('conversation', { memberID: long });
      if (second % 8 === 0) { await call('snapshot', {}); await call('announcements', { appVersion: '0.3.0' }); }
      if (second % 30 === 0) await call('inbox', {});
      const next = started + (second + 1) * 1000;
      if (next > Date.now()) await pause(next - Date.now());
    }
    return totals;
  }
  for (const synced of syncs ? [false, true] : [false]) {
    const totals = await session(synced);
    results.session.push({ synced, seconds: SESSION_SECONDS, ...totals });
    console.log(`\n${SESSION_SECONDS} s with a chat open (${synced ? 'incremental sync' : 'before: whole replies'}): ${totals.requests} requests, received ${kb(totals.received)}, sent ${kb(totals.sent)}`);
  }

  // 3. Round trips from Node: same Wi-Fi and relay, chat poll and message send.
  async function timing(route, command, parameters, count) {
    const ms = [];
    for (let index = 0; index < count; index++) ms.push((await request(route, command, typeof parameters === 'function' ? parameters() : parameters)).ms);
    const row = { client: 'node', route: route.kind, command, count, p50: percentile(ms, 0.5), p95: percentile(ms, 0.95), max: Math.max(...ms) };
    results.timings.push(row);
    console.log(`  node  ${row.route.padEnd(5)} ${command.padEnd(12)} n=${count} p50 ${row.p50.toFixed(1)} ms  p95 ${row.p95.toFixed(1)} ms  max ${row.max.toFixed(1)} ms`);
  }
  console.log('\nRound trips (Node client, keep-alive):');
  for (const route of [local, relay]) {
    await timing(route, 'conversation', { memberID: long }, POLLS);
    await timing(route, 'message', () => ({ memberID: long, text: `Timing ${randomUUID().slice(0, 8)}` }), 10);
  }
  // A chat poll that arrives while a 30-member snapshot is being built.
  const contended = [];
  for (let index = 0; index < 15; index++) {
    const snapshotting = request(local, 'snapshot');
    await pause(5);
    contended.push((await request(local, 'conversation', { memberID: long })).ms);
    await snapshotting;
  }
  const alone = [];
  for (let index = 0; index < 15; index++) alone.push((await request(local, 'snapshot')).ms);
  results.timings.push({ client: 'node', route: 'local', command: 'conversation during snapshot', count: 15, p50: percentile(contended, 0.5), p95: percentile(contended, 0.95), max: Math.max(...contended) });
  results.timings.push({ client: 'node', route: 'local', command: 'snapshot alone', count: 15, p50: percentile(alone, 0.5), p95: percentile(alone, 0.95), max: Math.max(...alone) });
  console.log(`  node  local conversation while a snapshot builds: p50 ${percentile(contended, 0.5).toFixed(1)} ms p95 ${percentile(contended, 0.95).toFixed(1)} ms (snapshot alone p50 ${percentile(alone, 0.5).toFixed(1)} ms)`);

  // 4. The Swift client the app ships, if the phone repository is at hand.
  if (process.env.SQUAD_MOBILE_PROJECT) {
    const specFile = join(bridge.directory, 'bench-spec.json'), resultFile = join(bridge.directory, 'bench-swift.json');
    await writeFile(specFile, JSON.stringify({ computer: { id: offer.computerID, name: offer.computerName, endpoint: local.endpoint, deviceID, deviceKey: key.toString('base64'),
      pairedAt: 0, routes: [local, relay] }, memberID: long, awayEndpoint: 'http://172.31.255.254:29323', polls: POLLS, pollInterval: 3, messages: 10, out: resultFile }), { mode: 0o600 });
    console.log('\nRound trips (Swift MobileClient):');
    const child = spawn('swift', ['run', '--package-path', process.env.SQUAD_MOBILE_PROJECT, 'SquadMobileProbe', '--bench', specFile], { stdio: 'inherit' });
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
    if (code !== 0) throw Error(`The Swift bench exited ${code}.`);
    results.swift = JSON.parse(await readFile(resultFile, 'utf8'));
  }
  if (out) await writeFile(out, JSON.stringify(results, null, 2));
} catch (error) { if (!error.done) throw error; } finally {
  await bridge.close();
  await runtime.dispose();
}
