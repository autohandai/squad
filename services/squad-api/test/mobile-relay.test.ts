import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes, randomUUID } from "node:crypto";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { z } from "zod";
import { createMobileService } from "../../../server/mobile/service.mjs";
import { openPacket, sealPacket } from "../../../server/mobile/protocol.mjs";
import { createMobileRelay } from "../../../server/mobile/relay.mjs";
import { pairingURL } from "../../../server/mobile/protocol.mjs";
import { until } from "../../../scripts/lib/reliability-browser.mjs";
import { startMobileFixture } from "../../../scripts/lib/mobile-fixture.mjs";

let runtime: Miniflare, alice = "", bob = "";
/**
 * The phone's Swift probe. SQUAD_MOBILE_PROBE names a binary built beforehand,
 * so the probe can run inside a network sandbox, where SwiftPM can't build.
 */
const swiftProbe = (args: string[]): [string, string[]] => process.env.SQUAD_MOBILE_PROBE
  ? [process.env.SQUAD_MOBILE_PROBE, args] : ["swift", ["run", "--package-path", process.env.SQUAD_MOBILE_PROJECT!, "SquadMobileProbe", ...args]];
const apiName = "squad-mobile-relay-test";
const registration = { computerID: "fixture-computer", actorID: "alice", ownerScope: "a".repeat(64) };
async function call(path: string, method = "GET", value?: unknown, session = alice) {
  const response = await runtime.dispatchFetch(`https://squad.example.test${path}`, {
    method, headers: { ...(session ? { authorization: `Bearer ${session}`, "x-autohand-identity": session === bob ? "identity-bob" : "identity-alice" } : {}), ...(value === undefined ? {} : { "content-type": "application/json" }) },
    ...(value === undefined ? {} : { body: JSON.stringify(value) }),
  });
  return { status: response.status, json: await response.json<{ success: boolean; data: { token: string; roomID: string; relayToken: string; endpoint: string }; error?: { code: string } }>() };
}

before(async () => {
  const bundle = await build({ entryPoints: ["src/index.ts"], bundle: true, write: false, format: "esm", platform: "browser", target: "es2024", external: ["cloudflare:workers"] });
  runtime = new Miniflare(convertV4MiniflareOptions({ workers: [{ name: apiName, modules: true, script: bundle.outputFiles[0].text,
    compatibilityDate: "2026-10-27", d1Databases: ["DB"], r2Buckets: ["MEMORY", "RELEASES"],
    durableObjects: { MOBILE_RELAYS: { className: "MobileRelay", useSQLite: true } },
    bindings: { IDENTITY_ORIGIN: "https://api.autohand.ai", WEB_ORIGIN: "https://squad.example.test", RELEASE_PUBLISHER_TOKEN: "fixture-not-for-relay-authority" },
    outboundService: "relay-identity-fixture",
  }, { name: "relay-identity-fixture", modules: true, compatibilityDate: "2026-10-27", script: `export default {fetch(request) {
    const value=request.headers.get('authorization');
    const who=value==='Bearer fixture-only-no-provider'?'fixture-owner':value?.replace('Bearer identity-','');
    if(!['alice','bob','fixture-owner'].includes(who))return Response.json({success:false},{status:401});
    return Response.json({success:true,profile:{id:who,email:who+'@example.test',name:who,status:'active'}});
  }}` }] }));
  const db = await runtime.getD1Database("DB", apiName);
  for (const name of (await readdir("migrations")).filter(name => name.endsWith(".sql")).sort()) {
    const migration = await readFile(`migrations/${name}`, "utf8");
    await db.batch(migration.split(";").filter(sql => sql.trim()).map(sql => db.prepare(sql)));
  }
  alice = (await call("/v1/auth/exchange", "POST", { identityToken: "identity-alice", deviceName: "Alice computer" }, "")).json.data.token;
  bob = (await call("/v1/auth/exchange", "POST", { identityToken: "identity-bob", deviceName: "Bob computer" }, "")).json.data.token;
});

test("the desktop relay setting dispatches phone work to the canonical queue", async () => {
  const fixture = await startMobileFixture({ relayApiUrl: (await runtime.ready).origin });
  let approval: ReturnType<typeof setInterval> | undefined;
  let approvalFailure: unknown;
  let probe: ReturnType<typeof spawn> | undefined;
  try {
    const configured = await fixture.bridge.api('/api/mobile/config', 'PUT', { enabled: true, mode: 'relay', endpoint: '', port: 0 });
    assert.equal(configured.success, true, configured.error);
    assert.equal(configured.data.listening, true, configured.data.error);
    const offered = await fixture.bridge.api('/api/mobile/pair', 'POST'); assert.equal(offered.success, true, offered.error);
    const link = new URL(offered.data.link), offer = JSON.parse(Buffer.from(link.searchParams.get('data')!, 'base64url').toString());
    assert.equal(pairingURL(offer), offered.data.link);
    if (process.env.SQUAD_MOBILE_PROJECT) {
      const file = join(fixture.bridge.directory, 'relay-offer.txt');
      await writeFile(file, offered.data.link, { mode: 0o600 });
      let approving = false;
      approval = setInterval(() => {
        if (approving) return;
        approving = true;
        void (async () => {
          try {
            const code = await readFile(file + '.approve', 'utf8'), pending = (await fixture.bridge.api('/api/mobile/status')).data.pending;
            if (pending) {
              assert.equal(code, pending.code, 'Swift and the actual computer must display the same code');
              const result = await fixture.bridge.api('/api/mobile/approve', 'POST', { pairingID: pending.pairingID, code });
              assert.equal(result.success, true, result.error);
            }
          } catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
        })().finally(() => { approving = false; }).catch(error => { approvalFailure = error; probe?.kill('SIGTERM'); });
      }, 50);
      const child = probe = spawn(...swiftProbe([file]), { stdio: 'inherit' });
      const deadline = setTimeout(() => child.kill('SIGTERM'), 120_000);
      try {
        const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
        if (approvalFailure) throw approvalFailure;
        assert.equal(code, 0, 'the actual Swift relay client must pass');
      }
      finally { clearTimeout(deadline); }
    } else {
      const key = randomBytes(32), deviceID = randomUUID();
      const send = async (command: string, parameters: Record<string, unknown> = {}, pair = false) => {
        const secret = pair ? Buffer.from(offer.secret, 'base64') : key;
        const packet = sealPacket({ issuedAt: Date.now() / 1000, command, parameters }, secret, { kind: pair ? 'pair' : 'device', computerID: offer.computerID, peerID: pair ? offer.pairingID : deviceID, requestID: randomUUID() }, 'request');
        const response = await fetch(offer.endpoint + '/v1/mobile', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ relayToken: offer.relayToken, packet }) });
        assert.equal(response.status, 200); return openPacket(await response.json(), secret, 'response');
      };
      assert.equal((await send('pair.claim', { deviceID, deviceName: 'Queue phone', deviceKey: key.toString('base64') }, true)).data.state, 'pending');
      const pending = (await fixture.bridge.api('/api/mobile/status')).data.pending;
      assert.equal((await fixture.bridge.api('/api/mobile/approve', 'POST', { pairingID: pending.pairingID, code: pending.code })).success, true);
      const sent = await send('message', { memberID: fixture.member.id, text: 'Relay canonical queue WAIT_FOR_PHONE' });
      assert.equal(sent.ok, true, sent.error);
      const turnStatus = async () => {
        const chat = await send('conversation', { memberID: fixture.member.id, jobs: true });
        assert.equal(chat.ok, true, chat.error);
        return chat.data.turns.find((turn: { id: string }) => turn.id === `queue-${sent.data.messageID}`);
      };
      await until(async () => (await turnStatus())?.status === 'running', 'relay phone sees the running turn');
      await writeFile(join(fixture.bridge.directory, 'phone-turn-release'), '');
      await until(async () => {
        const turn = await turnStatus();
        return turn?.status === 'complete' && turn.reply === 'Message received on this computer.';
      }, 'relay phone sees the completed reply to the same send');
      assert.equal((await send('device.disconnect')).data.removed, true);
    }
    const queue = (await fixture.bridge.api(`/api/queues/${fixture.member.id}`)).data;
    assert.equal(queue.items.length, 1);
    const deadline = Date.now() + 10_000;
    while ((await fixture.bridge.api(`/api/queues/${fixture.member.id}`)).data.items[0].status !== 'done') {
      if (Date.now() > deadline) throw Error('The actual relay queue did not finish.');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal((await readFile(fixture.counter, 'utf8')).trim().split('\n').length, 1);
    assert.equal((await fixture.bridge.api('/api/mobile/status')).data.devices.length, 0);
  } finally { clearInterval(approval); if (probe && probe.exitCode === null && probe.signalCode === null) probe.kill('SIGTERM'); await fixture.bridge.close(); }
});

test("a phone first approved on the local network reaches the same computer through the relay without a new QR", async () => {
  const fixture = await startMobileFixture({ relayApiUrl: (await runtime.ready).origin });
  try {
    // Today's 0.1 situation: paired while the computer listened locally only.
    const local = await fixture.bridge.api('/api/mobile/config', 'PUT', { enabled: true, local: true, relay: false, tunnel: false, endpoint: '', port: 0 });
    assert.equal(local.success, true, local.error);
    const port = Number(new URL(local.data.routes.find((route: { kind: string }) => route.kind === 'local').endpoint).port);
    const offered = await fixture.bridge.api('/api/mobile/pair', 'POST'); assert.equal(offered.success, true, offered.error);
    const offer = JSON.parse(Buffer.from(new URL(offered.data.link).searchParams.get('data')!, 'base64url').toString());
    assert.equal(offer.relayToken, undefined, 'a local-only offer carries no relay capability');
    const key = randomBytes(32), deviceID = randomUUID();
    const seal = (command: string, parameters: Record<string, unknown>, pair: boolean, requestID = randomUUID()) => sealPacket({ issuedAt: Date.now() / 1000, command, parameters }, pair ? Buffer.from(offer.secret, 'base64') : key,
      { kind: pair ? 'pair' : 'device', computerID: offer.computerID, peerID: pair ? offer.pairingID : deviceID, requestID }, 'request');
    const direct = async (command: string, parameters: Record<string, unknown> = {}, pair = false) => {
      const response = await fetch(`http://127.0.0.1:${port}/v1/mobile`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(seal(command, parameters, pair)) });
      assert.equal(response.status, 200); return openPacket(await response.json(), pair ? Buffer.from(offer.secret, 'base64') : key, 'response');
    };
    const relayed = (endpoint: string, relayToken: string, packet: unknown) => fetch(endpoint + '/v1/mobile', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ relayToken, packet }) });
    assert.equal((await direct('pair.claim', { deviceID, deviceName: 'Wi-Fi phone', deviceKey: key.toString('base64') }, true)).data.state, 'pending');
    const pending = (await fixture.bridge.api('/api/mobile/status')).data.pending;
    assert.equal((await fixture.bridge.api('/api/mobile/approve', 'POST', { pairingID: pending.pairingID, code: pending.code })).success, true);
    assert.deepEqual((await direct('snapshot')).data.routes.map((route: { kind: string }) => route.kind), ['local'], 'only routes that exist are advertised');

    // The owner turns the relay on beside the local listener: no new QR.
    const both = await fixture.bridge.api('/api/mobile/config', 'PUT', { enabled: true, local: true, relay: true, tunnel: false, endpoint: '', port });
    assert.equal(both.success, true, both.error);
    assert.deepEqual(both.data.routes.map((route: { kind: string; connected: boolean }) => [route.kind, route.connected]), [['local', true], ['relay', true]]);
    let routes: { kind: string; endpoint: string; relayToken?: string }[] = [];
    const deadline = Date.now() + 10_000;
    while (!(routes = (await direct('snapshot')).data.routes).find(route => route.kind === 'relay')?.relayToken) {
      assert.ok(Date.now() < deadline, 'the relay grant reaches the phone in its encrypted snapshot');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const relay = routes.find(route => route.kind === 'relay')!;
    assert.match(relay.endpoint, /\/mobile\/[a-f0-9]{64}$/); assert.match(relay.relayToken!, /^[a-f0-9]{64}$/);
    const away = await relayed(relay.endpoint, relay.relayToken!, seal('message', { memberID: fixture.member.id, text: 'Sent from away' }, false));
    assert.equal(away.status, 200, 'the locally approved phone is accepted through the relay');
    assert.equal(openPacket(await away.json(), key, 'response').ok, true);
    assert.equal((await relayed(relay.endpoint, '0'.repeat(64), seal('snapshot', {}, false))).status, 403, 'only the granted capability routes');

    // A relay restart keeps the same grant: no churn of what the phone holds.
    await fixture.bridge.api('/api/mobile/config', 'PUT', { enabled: true, local: true, relay: true, tunnel: false, endpoint: '', port });
    const again = (await direct('snapshot')).data.routes.find((route: { kind: string }) => route.kind === 'relay');
    assert.equal(again.relayToken, relay.relayToken);
    assert.equal((await relayed(relay.endpoint, relay.relayToken!, seal('snapshot', {}, false))).status, 200);

    // Local revocation also ends the granted relay route.
    const device = (await fixture.bridge.api('/api/mobile/status')).data.devices[0];
    assert.equal((await fixture.bridge.api(`/api/mobile/devices/${device.id}`, 'DELETE')).success, true);
    assert.equal((await relayed(relay.endpoint, relay.relayToken!, seal('snapshot', {}, false))).status, 403);
  } finally { await fixture.bridge.close(); }
});

test("a new QR names every route; a phone pairs on one and the relay approves the same device", async () => {
  const fixture = await startMobileFixture({ relayApiUrl: (await runtime.ready).origin });
  try {
    const both = await fixture.bridge.api('/api/mobile/config', 'PUT', { enabled: true, local: true, relay: true, tunnel: false, endpoint: '', port: 0 });
    assert.equal(both.success, true, both.error);
    const offered = await fixture.bridge.api('/api/mobile/pair', 'POST'); assert.equal(offered.success, true, offered.error);
    const offer = JSON.parse(Buffer.from(new URL(offered.data.link).searchParams.get('data')!, 'base64url').toString());
    assert.deepEqual(offer.routes.map((route: { kind: string }) => route.kind), ['local'], 'the QR adds the direct route beside its relay endpoint');
    assert.match(offer.endpoint, /\/mobile\/[a-f0-9]{64}$/, 'older phones that read only `endpoint` get the route that works away from home');
    assert.match(offer.relayToken, /^[a-f0-9]{64}$/);
    assert.equal(JSON.stringify(offer).includes('fixture-only-no-provider'), false, 'no account credential in the QR');
    const port = Number(new URL(offer.routes[0].endpoint).port), key = randomBytes(32), deviceID = randomUUID();
    const seal = (command: string, parameters: Record<string, unknown>, pair: boolean) => sealPacket({ issuedAt: Date.now() / 1000, command, parameters }, pair ? Buffer.from(offer.secret, 'base64') : key,
      { kind: pair ? 'pair' : 'device', computerID: offer.computerID, peerID: pair ? offer.pairingID : deviceID, requestID: randomUUID() }, 'request');
    const claim = await fetch(`http://127.0.0.1:${port}/v1/mobile`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(seal('pair.claim', { deviceID, deviceName: 'Two-route phone', deviceKey: key.toString('base64') }, true)) });
    assert.equal(claim.status, 200);
    const pending = (await fixture.bridge.api('/api/mobile/status')).data.pending;
    const approved = await fixture.bridge.api('/api/mobile/approve', 'POST', { pairingID: pending.pairingID, code: pending.code });
    assert.equal(approved.success, true, approved.error);
    // The QR's relay capability was promoted for this device at approval.
    const viaQR = await fetch(offer.endpoint + '/v1/mobile', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ relayToken: offer.relayToken, packet: seal('snapshot', {}, false) }) });
    assert.equal(viaQR.status, 200);
    assert.ok(openPacket(await viaQR.json(), key, 'response').data.routes.some((route: { kind: string; relayToken?: string }) => route.kind === 'relay' && route.relayToken));
  } finally { await fixture.bridge.close(); }
});

test("the Swift client paired on the local network learns the relay and sends through it", { skip: !process.env.SQUAD_MOBILE_PROJECT }, async () => {
  const fixture = await startMobileFixture({ relayApiUrl: (await runtime.ready).origin });
  let probe: ReturnType<typeof spawn> | undefined;
  try {
    const local = await fixture.bridge.api('/api/mobile/config', 'PUT', { enabled: true, local: true, relay: false, tunnel: false, endpoint: '', port: 0 });
    assert.equal(local.success, true, local.error);
    const port = Number(new URL(local.data.routes[0].endpoint).port);
    const offered = await fixture.bridge.api('/api/mobile/pair', 'POST'); assert.equal(offered.success, true, offered.error);
    const file = join(fixture.bridge.directory, 'routes-offer.txt');
    await writeFile(file, offered.data.link, { mode: 0o600 });
    const child = probe = spawn(...swiftProbe(['--routes', file]), { stdio: 'inherit' });
    const exited = new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
    const deadline = Date.now() + 120_000;
    let code = '';
    while (!code) {
      assert.ok(Date.now() < deadline, 'the Swift client claims the local offer');
      code = await readFile(file + '.approve', 'utf8').catch(() => '');
      if (!code) await new Promise(resolve => setTimeout(resolve, 100));
    }
    const pending = (await fixture.bridge.api('/api/mobile/status')).data.pending;
    assert.equal(code, pending.code, 'Swift and the computer display the same code');
    assert.equal((await fixture.bridge.api('/api/mobile/approve', 'POST', { pairingID: pending.pairingID, code })).success, true);
    // Only now does the owner turn on the relay, as on a computer upgraded after pairing.
    const both = await fixture.bridge.api('/api/mobile/config', 'PUT', { enabled: true, local: true, relay: true, tunnel: false, endpoint: '', port });
    assert.equal(both.success, true, both.error);
    const timer = setTimeout(() => child.kill('SIGTERM'), 120_000);
    try { assert.equal(await exited, 0, 'the actual Swift client reaches the relay with its granted route'); } finally { clearTimeout(timer); }
    assert.deepEqual((await fixture.bridge.api(`/api/queues/${fixture.member.id}`)).data.items.map((item: { text: string }) => item.text), ['Hello through the relay', 'Left with the relay'],
      'the mail Swift sealed ran once, and its direct retry did not add another');
  } finally { if (probe && probe.exitCode === null && probe.signalCode === null) probe.kill('SIGTERM'); await fixture.bridge.close(); }
});

/** The relay, reached through a proxy that holds standing-grant writes for a while. */
async function slowGrants(origin: string, delayMs: number) {
  const { createServer } = await import("node:http"), { connect } = await import("node:net");
  const target = new URL(origin);
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(chunk as Buffer);
    if (String(request.url).endsWith("/devices/grants")) await new Promise(resolve => setTimeout(resolve, delayMs));
    const headers = Object.fromEntries(Object.entries(request.headers).filter(([key]) => !["host", "connection", "content-length"].includes(key)).map(([key, value]) => [key, String(value)]));
    const answer = await fetch(origin + request.url, { method: request.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
    response.writeHead(answer.status, { "content-type": answer.headers.get("content-type") || "application/json" });
    response.end(Buffer.from(await answer.arrayBuffer()));
  });
  server.on("upgrade", (request, socket, head) => {
    const upstream = connect(Number(target.port), target.hostname, () => {
      upstream.write(`${request.method} ${request.url} HTTP/1.1\r\n${Object.entries(request.headers).map(([key, value]) => `${key}: ${key === "host" ? target.host : value}`).join("\r\n")}\r\n\r\n`);
      upstream.write(head); upstream.pipe(socket); socket.pipe(upstream);
    });
    const end = () => { upstream.destroy(); socket.destroy(); };
    upstream.on("error", end); socket.on("error", end);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, close: () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); } };
}

test("approving a phone waits for its standing relay grant, so its first snapshot carries it", async () => {
  const proxy = await slowGrants((await runtime.ready).origin, 500);
  const fixture = await startMobileFixture({ relayApiUrl: proxy.url });
  try {
    const both = await fixture.bridge.api('/api/mobile/config', 'PUT', { enabled: true, local: true, relay: true, tunnel: false, endpoint: '', port: 0 });
    assert.equal(both.success, true, both.error);
    const offered = await fixture.bridge.api('/api/mobile/pair', 'POST'); assert.equal(offered.success, true, offered.error);
    const offer = JSON.parse(Buffer.from(new URL(offered.data.link).searchParams.get('data')!, 'base64url').toString());
    const port = Number(new URL(offer.routes[0].endpoint).port), key = randomBytes(32), deviceID = randomUUID();
    const seal = (command: string, parameters: Record<string, unknown>, pair: boolean) => sealPacket({ issuedAt: Date.now() / 1000, command, parameters }, pair ? Buffer.from(offer.secret, 'base64') : key,
      { kind: pair ? 'pair' : 'device', computerID: offer.computerID, peerID: pair ? offer.pairingID : deviceID, requestID: randomUUID() }, 'request');
    const direct = (packet: unknown) => fetch(`http://127.0.0.1:${port}/v1/mobile`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(packet) });
    assert.equal((await direct(seal('pair.claim', { deviceID, deviceName: 'Slow-grant phone', deviceKey: key.toString('base64') }, true))).status, 200);
    const pending = (await fixture.bridge.api('/api/mobile/status')).data.pending;
    assert.equal((await fixture.bridge.api('/api/mobile/approve', 'POST', { pairingID: pending.pairingID, code: pending.code })).success, true);
    const first = await direct(seal('snapshot', {}, false));
    assert.equal(first.status, 200);
    const routes = openPacket(await first.json(), key, 'response').data.routes;
    assert.ok(routes.some((route: { kind: string; relayToken?: string }) => route.kind === 'relay' && route.relayToken), `the first snapshot after approval names this phone's relay grant: ${JSON.stringify(routes.map((route: { kind: string; relayToken?: string }) => [route.kind, Boolean(route.relayToken)]))}`);
  } finally { await fixture.bridge.close(); await proxy.close(); }
});

test("an approved device's standing grant routes device packets only, within the device limit", async () => {
  const room = await call("/v1/mobile-relays", "POST", { ...registration, computerID: "grant-computer" });
  const control = `/v1/mobile-relays/${room.json.data.roomID}`;
  const grants = Array.from({ length: 21 }, () => ({ deviceID: randomUUID(), hash: randomBytes(32).toString("hex") }));
  assert.equal((await call(`${control}/devices/grants`, "POST", { grants: grants.slice(0, 20) })).status, 200);
  assert.equal((await call(`${control}/devices/grants`, "POST", { grants: grants.slice(0, 20) })).status, 200, "re-asserting the same grants is idempotent");
  assert.equal((await call(`${control}/devices/grants`, "POST", { grants: [grants[20]] })).json.error?.code, "device_limit");
  assert.equal((await call(`${control}/devices/grants`, "POST", { grants: [{ deviceID: grants[0].deviceID, hash: "A".repeat(64) }] })).status, 400);
  assert.equal((await call(`${control}/devices/grants`, "POST", { grants: grants.slice(0, 1) }, bob)).status, 404, "another actor cannot grant routes into this room");
  assert.equal((await call(`${control}/devices/sync`, "POST", { deviceIDs: [] })).status, 200);
  assert.equal((await call(`${control}/devices/grants`, "POST", { grants: [grants[20]] })).status, 200, "sync removed grants for devices the computer no longer keeps");
});

test("native iPhone UI pairs, chats and revokes through the outbound relay", { skip: !process.env.SQUAD_MOBILE_NATIVE_DEVICE || !process.env.SQUAD_MOBILE_PROJECT }, async () => {
  const child = spawn(process.execPath, [join(process.env.SQUAD_MOBILE_PROJECT!, 'Scripts/native-smoke.mjs'), fileURLToPath(new URL('../../../', import.meta.url)), process.env.SQUAD_MOBILE_NATIVE_DEVICE!], {
    stdio: 'inherit', env: { ...process.env, SQUAD_MOBILE_RELAY_API_URL: (await runtime.ready).origin },
  });
  const timeout = setTimeout(() => child.kill('SIGTERM'), 10 * 60_000);
  try { assert.equal(await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); }), 0); }
  finally { clearTimeout(timeout); if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); }
});
after(async () => { await runtime?.dispose(); });

test("relay registration is private to the current actor and owner scope", async () => {
  assert.equal((await call("/v1/mobile-relays", "POST", registration, "")).status, 401);
  const room = await call("/v1/mobile-relays", "POST", registration);
  assert.equal(room.status, 201, JSON.stringify(room.json));
  assert.match(room.json.data.roomID, /^[a-f0-9]{64}$/);
  assert.equal((await call("/v1/mobile-relays", "POST", registration)).json.data.roomID, room.json.data.roomID, "reconnect keeps this actor/owner/computer route");
  assert.equal((await call("/v1/mobile-relays", "POST", registration, bob)).status, 403, "another actor cannot register this host identity");
  const other = await call("/v1/mobile-relays", "POST", { ...registration, actorID: "bob" }, bob);
  assert.notEqual(other.json.data.roomID, room.json.data.roomID);
  const dataset = await call("/v1/mobile-relays", "POST", { ...registration, ownerScope: "b".repeat(64) });
  assert.notEqual(dataset.json.data.roomID, room.json.data.roomID, "a new owner/dataset gets an independent relay");
});

test("the relay forwards ciphertext only after approval, and revocation closes that phone route", async () => {
  const directory = await mkdtemp(join(tmpdir(), "squad-relay-phone-"));
  let executions = 0;
  const service = await createMobileService({ directory, computerName: "Ciphertext fixture", assertCurrent: async () => {}, execute: async () => ({ receipt: ++executions }) });
  let host: Awaited<ReturnType<Miniflare["dispatchFetch"]>>["webSocket"] = null;
  try {
    const room = await call("/v1/mobile-relays", "POST", { ...registration, computerID: service.computerID });
    const control = `/v1/mobile-relays/${room.json.data.roomID}`;
    const offer = await service.createOffer("http://127.0.0.1:1");
    const created = await call(`${control}/offers`, "POST", { pairingID: offer.pairingID, expiresAt: offer.expiresAt });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const { relayToken, endpoint } = created.json.data;
    assert.match(relayToken, /^[a-f0-9]{64}$/);
    const key = randomBytes(32), deviceID = randomUUID(), pairingKey = Buffer.from(offer.secret, "base64");
    const packet = (command: string, parameters: Record<string, unknown> = {}, pair = false, requestID = randomUUID()) => sealPacket({ issuedAt: Date.now() / 1000, command, parameters }, pair ? pairingKey : key,
      { kind: pair ? "pair" : "device", computerID: offer.computerID, peerID: pair ? offer.pairingID : deviceID, requestID }, "request");
    const forward = (value: unknown, token = relayToken) => runtime.dispatchFetch(endpoint + "/v1/mobile", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ relayToken: token, packet: value }),
    });
    const claim = packet("pair.claim", { deviceID, deviceName: "Fixture iPhone", deviceKey: key.toString("base64") }, true);
    assert.equal((await forward(claim, "0".repeat(64))).status, 403);
    assert.equal((await forward(claim)).status, 503, "offline host is never reported as connected");
    assert.equal((await call(`${control}/host`, "GET", undefined, bob)).status, 404);
    const upgraded = await runtime.dispatchFetch(`https://squad.example.test${control}/host`, { headers: { authorization: `Bearer ${alice}`, "x-autohand-identity": "identity-alice", upgrade: "websocket" } });
    assert.equal(upgraded.status, 101);
    host = upgraded.webSocket; assert.ok(host);
    const socket = host, errors: unknown[] = [];
    socket.addEventListener("message", event => {
      const decoded = z.object({ type: z.string() }).passthrough().parse(JSON.parse(String(event.data)));
      if (decoded.type !== "packet") return;
      const message = z.object({ type: z.literal("packet"), id: z.uuid(), packet: z.unknown() }).strict().parse(decoded);
      void service.packet(message.packet).then(response => socket.send(JSON.stringify({ type: "packet.reply", id: message.id, packet: response }))).catch(error => {
        const status = error instanceof Error && "status" in error && error.status === 401 ? 401 : 503;
        if (status !== 401) errors.push(error);
        socket.send(JSON.stringify({ type: "packet.error", id: message.id, status }));
      });
    });
    socket.accept();
    const claimed = await forward(claim);
    assert.equal(claimed.status, 200);
    assert.equal(openPacket(await claimed.json(), pairingKey, "response").data.state, "pending");
    assert.equal((await forward(packet("message", { text: "Encrypted phone work" }))).status, 403, "bootstrap capability cannot dispatch device commands");
    await service.approve(offer.pairingID, service.status().pending.code);
    assert.equal((await call(`${control}/offers/${offer.pairingID}/approve`, "POST", { deviceID })).status, 200);
    const message = packet("message", { text: "Encrypted phone work" });
    assert.equal((await forward({ ...message, sealed: "A".repeat(100) })).status, 401, "an invalid ciphertext cannot close the computer connection");
    const first = await forward(message); assert.equal(first.status, 200);
    const original = openPacket(await first.json(), key, "response");
    const retry = await forward(message); assert.equal(retry.status, 200);
    assert.deepEqual(openPacket(await retry.json(), key, "response"), original);
    assert.equal(executions, 1, "transport retries retain the computer's durable receipt");
    assert.equal((await call(`${control}/devices/${deviceID}`, "DELETE")).status, 200);
    assert.equal((await forward(message)).status, 403, "revoked routing capability cannot reach the host");
    assert.equal(executions, 1); assert.deepEqual(errors, []);
  } finally { host?.close(); await rm(directory, { recursive: true, force: true }); }
});

test("the production computer client pairs, reconnects with retained credentials and synchronizes local revocation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "squad-relay-client-"));
  const baseUrl = (await runtime.ready).origin;
  let relay: ReturnType<typeof createMobileRelay> | undefined;
  let executions = 0;
  const options = { directory, computerName: "Outbound computer", assertCurrent: async () => {}, execute: async () => ({ receipt: ++executions }),
    beforeApprove: (input: { pairingID: string; deviceID: string }) => relay?.approve(input), afterRevoke: (id: string) => relay?.revoke(id) };
  const identity = () => ({ token: "identity-alice", actorID: "alice" });
  try {
    let service = await createMobileService(options);
    const computerID = service.computerID;
    service = await createMobileService(options);
    assert.equal(service.computerID, computerID, "computer identity survives restart before its first approval");
    relay = createMobileRelay({ service, identity, ownerScope: "c".repeat(64), baseUrl });
    await relay.start(); assert.equal(relay.status().connected, true, relay.status().error);
    const offer = await service.createOffer(metadata => relay!.offer(metadata));
    assert.match(offer.endpoint, /^http:\/\/127\.0\.0\.1:\d+\/mobile\/[a-f0-9]{64}$/);
    assert.ok(offer.relayToken); assert.equal(new URL(offer.endpoint).search, "");
    const deviceID = randomUUID(), key = randomBytes(32), pairKey = Buffer.from(offer.secret, "base64");
    const request = (command: string, parameters: Record<string, unknown> = {}, pair = false, requestID = randomUUID()) => sealPacket({ command, parameters, issuedAt: Date.now() / 1000 }, pair ? pairKey : key,
      { kind: pair ? "pair" : "device", peerID: pair ? offer.pairingID : deviceID, computerID, requestID }, "request");
    const forward = (packet: unknown) => fetch(offer.endpoint + "/v1/mobile", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ relayToken: offer.relayToken, packet }) });
    const claim = await forward(request("pair.claim", { deviceID, deviceName: "Phone", deviceKey: key.toString("base64") }, true));
    assert.equal(claim.status, 200);
    assert.equal(openPacket(await claim.json(), pairKey, "response").data.state, "pending");
    await service.approve(offer.pairingID, service.status().pending.code);
    const message = request("message", { text: "Actual outbound WebSocket" });
    assert.equal((await forward(message)).status, 200);
    assert.equal(executions, 1);
    relay.close();
    service = await createMobileService(options);
    relay = createMobileRelay({ service, identity, ownerScope: "c".repeat(64), baseUrl });
    await relay.start(); assert.equal(relay.status().connected, true);
    assert.equal(relay.status().endpoint, offer.endpoint);
    assert.equal((await forward(message)).status, 200); assert.equal(executions, 1, "restart retains the same message receipt");
    relay.close(); relay = undefined;
    await service.revoke(deviceID); // Offline local revocation is durable.
    service = await createMobileService(options);
    relay = createMobileRelay({ service, identity, ownerScope: "c".repeat(64), baseUrl });
    await relay.start(); assert.equal(relay.status().connected, true);
    assert.equal((await forward(message)).status, 403, "reconnect removes cloud capabilities absent from the private local key store");
    assert.equal(executions, 1);
  } finally { relay?.close(); await rm(directory, { recursive: true, force: true }); }
});

test("an account lists the computers it connected through the relay, by name (ADR-0282)", async () => {
  const room = await call("/v1/mobile-relays", "POST", { ...registration, computerID: "named-computer" });
  assert.equal(room.status, 201);
  const named = await call(`/v1/mobile-relays/${room.json.data.roomID}/name`, "PUT", { computerName: "Studio Mac" });
  assert.equal(named.status, 200);
  assert.equal((await call(`/v1/mobile-relays/${room.json.data.roomID}/name`, "PUT", { computerName: "x" }, bob)).status, 404, "another account cannot rename it");
  assert.equal((await call(`/v1/mobile-relays/${room.json.data.roomID}/name`, "PUT", { computerName: "" })).status, 400);
  const listed = await runtime.dispatchFetch("https://squad.example.test/v1/mobile-relays", { headers: { authorization: `Bearer ${alice}`, "x-autohand-identity": "identity-alice" } });
  const body = await listed.json<{ data: { computers: { computerID: string; name: string; team: boolean; lastSeenAt: string }[] } }>();
  const row = body.data.computers.find(computer => computer.computerID === "named-computer");
  assert.equal(row?.name, "Studio Mac"); assert.equal(row?.team, false); assert.ok(row?.lastSeenAt);
  assert.ok(!JSON.stringify(body).includes(room.json.data.roomID), "no relay room id leaves the list");
  const bobs = await runtime.dispatchFetch("https://squad.example.test/v1/mobile-relays", { headers: { authorization: `Bearer ${bob}`, "x-autohand-identity": "identity-bob" } });
  assert.ok(!JSON.stringify(await bobs.json()).includes("Studio Mac"), "only the account's own computers");
});

// ADR-0300, the mailbox: the relay keeps a phone's sealed message for a
// computer that is away and hands it over when that computer connects. It
// stores ciphertext it cannot read, per approved device, capped, for a day.
test("a sealed message waits in the relay for a computer that is away and runs once when it connects", async () => {
  const directory = await mkdtemp(join(tmpdir(), "squad-relay-mailbox-"));
  const baseUrl = (await runtime.ready).origin;
  let relay: ReturnType<typeof createMobileRelay> | undefined, oldHost: WebSocket | null = null;
  const ran: string[] = [];
  const options = { directory, computerName: "Mailbox computer", assertCurrent: async () => {}, execute: async (_command: string, parameters: Record<string, unknown>) => { ran.push(String(parameters.text)); return { messageID: `m${ran.length}`, status: "queued" }; },
    beforeApprove: (input: { pairingID: string; deviceID: string }) => relay?.approve(input), afterRevoke: (id: string) => relay?.revoke(id) };
  const identity = () => ({ token: "identity-alice", actorID: "alice" });
  try {
    let service = await createMobileService(options);
    const computerID = service.computerID;
    relay = createMobileRelay({ service, identity, ownerScope: "d".repeat(64), baseUrl });
    await relay.start();
    const offer = await service.createOffer(metadata => relay!.offer(metadata));
    const deviceID = randomUUID(), key = randomBytes(32), pairKey = Buffer.from(offer.secret, "base64");
    const seal = (command: string, parameters: Record<string, unknown> = {}, { pair = false, requestID = randomUUID(), deferred = true, issuedAt = Date.now() / 1000 } = {}) =>
      sealPacket({ command, parameters, issuedAt, ...(deferred && !pair ? { deferred: true } : {}) }, pair ? pairKey : key, { kind: pair ? "pair" : "device", peerID: pair ? offer.pairingID : deviceID, computerID, requestID }, "request");
    const post = (path: string, value: unknown, method = "POST") => fetch(offer.endpoint + path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(value) });
    const leave = (packet: unknown, token = offer.relayToken) => post("/v1/mailbox", { relayToken: token, packet });
    const waiting = async () => (await (await post("/v1/mailbox/status", { relayToken: offer.relayToken })).json()).data.waiting;
    assert.equal((await post("/v1/mobile", { relayToken: offer.relayToken, packet: seal("pair.claim", { deviceID, deviceName: "Phone", deviceKey: key.toString("base64") }, { pair: true }) })).status, 200);
    assert.equal((await leave(seal("pair.status", { deviceID }, { pair: true }))).status, 403, "a pairing capability can't leave mail");
    await service.approve(offer.pairingID, service.status().pending.code);

    // The computer goes to sleep.
    relay.close(); relay = undefined;
    const first = seal("message", { memberID: "eva", text: "one" }), second = seal("message", { memberID: "eva", text: "two" });
    assert.equal((await post("/v1/mobile", { relayToken: offer.relayToken, packet: first })).status, 503, "asked directly, the relay says the computer is away");
    assert.equal((await leave(first)).status, 202);
    assert.equal((await leave(first)).status, 202, "leaving the same message twice keeps one");
    assert.equal((await leave(second)).status, 202);
    assert.equal(await waiting(), 2);
    assert.equal((await leave(first, "0".repeat(64))).status, 403, "only an approved device's grant can leave mail");
    assert.equal((await leave({ ...first, requestID: "big", sealed: "A".repeat(70_000) })).status, 413, "each message is capped");
    const dropped = seal("message", { memberID: "eva", text: "removed on the phone" });
    assert.equal((await leave(dropped)).status, 202);
    assert.equal((await post(`/v1/mailbox/${dropped.requestID}`, { relayToken: offer.relayToken }, "DELETE")).status, 200, "the phone can take back what it left");
    assert.equal(await waiting(), 2);
    // A computer that doesn't know the mailbox is never sent mail.
    const control = `/v1/mobile-relays/${new URL(offer.endpoint).pathname.split("/")[2]}`;
    const upgraded = await runtime.dispatchFetch(`https://squad.example.test${control}/host`, { headers: { authorization: `Bearer ${alice}`, "x-autohand-identity": "identity-alice", upgrade: "websocket" } });
    oldHost = upgraded.webSocket; assert.ok(oldHost);
    const seen: string[] = [];
    oldHost.addEventListener("message", event => seen.push(JSON.parse(String(event.data)).type));
    oldHost.accept();
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.deepEqual(seen.filter(type => type !== "relay.ready"), [], "an older computer gets no mail it can't read");
    oldHost.close(); oldHost = null;

    // It wakes: the mail runs once, in order, and leaves the relay.
    service = await createMobileService(options);
    relay = createMobileRelay({ service, identity, ownerScope: "d".repeat(64), baseUrl });
    await relay.start();
    const deadline = Date.now() + 5000;
    while ((ran.length < 2 || await waiting() > 0) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(ran, ["one", "two"]);
    assert.equal(await waiting(), 0, "acknowledged mail is deleted");
    // The phone asks directly afterwards with the same request: answered from the receipt.
    const direct = await post("/v1/mobile", { relayToken: offer.relayToken, packet: first });
    assert.equal(direct.status, 200);
    assert.equal(openPacket(await direct.json(), key, "response").data.messageID, "m1");
    // A copy left again (a replay) never runs twice.
    assert.equal((await leave(first)).status, 202);
    const settle = Date.now() + 5000;
    while (await waiting() > 0 && Date.now() < settle) await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(ran, ["one", "two"]);
    // Words older than a day are not run from the mailbox.
    assert.equal((await leave(seal("message", { memberID: "eva", text: "stale" }, { issuedAt: Date.now() / 1000 - 25 * 3600 }))).status, 202);
    // Not marked as left for later: the usual two minutes apply.
    assert.equal((await leave(seal("message", { memberID: "eva", text: "not deferred" }, { deferred: false, issuedAt: Date.now() / 1000 - 600 }))).status, 202);
    const late = Date.now() + 5000;
    while (await waiting() > 0 && Date.now() < late) await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(ran, ["one", "two"]);

    // Unpairing wipes the device's mail with its route.
    relay.close(); relay = undefined;
    assert.equal((await leave(seal("message", { memberID: "eva", text: "after unpair" }))).status, 202);
    await service.revoke(deviceID);
    service = await createMobileService(options);
    relay = createMobileRelay({ service, identity, ownerScope: "d".repeat(64), baseUrl });
    await relay.start();
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.deepEqual(ran, ["one", "two"], "a revoked phone's mail never runs");
    assert.equal((await post("/v1/mailbox/status", { relayToken: offer.relayToken })).status, 403);
  } finally { oldHost?.close(); relay?.close(); await rm(directory, { recursive: true, force: true }); }
});

test("the mailbox refuses past its count and rate limits", async () => {
  const room = await call("/v1/mobile-relays", "POST", { ...registration, computerID: "mailbox-limits", ownerScope: "e".repeat(64) });
  const control = `/v1/mobile-relays/${room.json.data.roomID}`;
  const token = "f".repeat(64), deviceID = randomUUID();
  const { createHash } = await import("node:crypto");
  assert.equal((await call(`${control}/devices/grants`, "POST", { grants: [{ deviceID, hash: createHash("sha256").update(token).digest("hex") }] })).status, 200);
  const endpoint = `https://squad.example.test/mobile/${room.json.data.roomID}`;
  const leave = (requestID: string) => runtime.dispatchFetch(endpoint + "/v1/mailbox", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ relayToken: token, packet: { version: 1, kind: "device", computerID: "mailbox-limits", peerID: deviceID, requestID, sealed: "A".repeat(60) } }) });
  const statuses: number[] = [];
  for (let index = 0; index < 101; index++) statuses.push((await leave(`r${index}`)).status);
  assert.equal(statuses.filter(status => status === 202).length, 100);
  assert.equal(statuses.at(-1), 429, "past 100 waiting for one phone, mail is refused and stays on the phone");
});

test("switched off, the mailbox answers like a relay without one", async () => {
  const bundle = await build({ entryPoints: ["src/index.ts"], bundle: true, write: false, format: "esm", platform: "browser", target: "es2024", external: ["cloudflare:workers"] });
  const off = new Miniflare(convertV4MiniflareOptions({ workers: [{ name: "squad-mailbox-off", modules: true, script: bundle.outputFiles[0].text, compatibilityDate: "2026-10-27", d1Databases: ["DB"],
    r2Buckets: ["MEMORY", "RELEASES"], durableObjects: { MOBILE_RELAYS: { className: "MobileRelay", useSQLite: true } },
    bindings: { IDENTITY_ORIGIN: "https://api.autohand.ai", WEB_ORIGIN: "https://squad.example.test", RELEASE_PUBLISHER_TOKEN: "fixture", SQUAD_MAILBOX: "off" } }] }));
  try {
    const db = await off.getD1Database("DB", "squad-mailbox-off");
    for (const name of (await readdir("migrations")).filter(name => name.endsWith(".sql")).sort()) await db.batch((await readFile(`migrations/${name}`, "utf8")).split(";").filter(sql => sql.trim()).map(sql => db.prepare(sql)));
    const room = "b".repeat(64);
    const response = await off.dispatchFetch(`https://squad.example.test/mobile/${room}/v1/mailbox`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ relayToken: "f".repeat(64), packet: {} }) });
    assert.equal(response.status, 404, "phones treat it as a relay without a mailbox and keep the message");
  } finally { await off.dispose(); }
});

/** A relay of its own, with storage that outlives `setOptions`, for the mailbox's clock and switch. */
async function ownRelay(bindings: Record<string, string>, persist: string) {
  const bundle = await build({ entryPoints: ["src/index.ts"], bundle: true, write: false, format: "esm", platform: "browser", target: "es2024", external: ["cloudflare:workers"] });
  const options = (extra: Record<string, string>) => convertV4MiniflareOptions({ durableObjectsPersist: persist, d1Persist: persist, workers: [{ name: "squad-mailbox-clock", modules: true, script: bundle.outputFiles[0].text,
    compatibilityDate: "2026-10-27", d1Databases: ["DB"], r2Buckets: ["MEMORY", "RELEASES"], durableObjects: { MOBILE_RELAYS: { className: "MobileRelay", useSQLite: true } },
    bindings: { IDENTITY_ORIGIN: "https://api.autohand.ai", WEB_ORIGIN: "https://squad.example.test", RELEASE_PUBLISHER_TOKEN: "fixture", ...bindings, ...extra }, outboundService: "clock-identity" },
    { name: "clock-identity", modules: true, compatibilityDate: "2026-10-27", script: "export default {fetch(){return Response.json({success:true,profile:{id:'alice',email:'alice@example.test',name:'alice',status:'active'}})}}" }] });
  const mf = new Miniflare(options({}));
  const db = await mf.getD1Database("DB", "squad-mailbox-clock");
  for (const name of (await readdir("migrations")).filter(name => name.endsWith(".sql")).sort()) await db.batch((await readFile(`migrations/${name}`, "utf8")).split(";").filter(sql => sql.trim()).map(sql => db.prepare(sql)));
  const fetchJSON = async (path: string, method: string, value: unknown, headers: Record<string, string> = {}) => {
    const response = await mf.dispatchFetch(`https://squad.example.test${path}`, { method, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(value) });
    return { status: response.status, json: await response.json<{ data: { token: string; roomID: string; waiting: number } }>() };
  };
  const session = (await fetchJSON("/v1/auth/exchange", "POST", { identityToken: "identity-alice", deviceName: "Clock computer" })).json.data.token;
  const auth = { authorization: `Bearer ${session}`, "x-autohand-identity": "identity-alice" };
  const roomID = (await fetchJSON("/v1/mobile-relays", "POST", { computerID: "clock", actorID: "alice", ownerScope: "a".repeat(64) }, auth)).json.data.roomID;
  const token = "c".repeat(64), deviceID = randomUUID();
  const { createHash } = await import("node:crypto");
  assert.equal((await fetchJSON(`/v1/mobile-relays/${roomID}/devices/grants`, "POST", { grants: [{ deviceID, hash: createHash("sha256").update(token).digest("hex") }] }, auth)).status, 200);
  const leaveWith = (requestID: string) => fetchJSON(`/mobile/${roomID}/v1/mailbox`, "POST", { relayToken: token, packet: { version: 1, kind: "device", computerID: "clock", peerID: deviceID, requestID, sealed: "A".repeat(60) } });
  const leave = async (requestID: string) => (await leaveWith(requestID)).status;
  const takeBack = async (requestID: string) => (await fetchJSON(`/mobile/${roomID}/v1/mailbox/${requestID}`, "DELETE", { relayToken: token })).status;
  // What the room holds, read without the clean-up a phone's request does.
  const held = async () => {
    const namespace = await mf.getDurableObjectNamespace("MOBILE_RELAYS", "squad-mailbox-clock") as unknown as { getByName(name: string): { mailCount(): Promise<number> } };
    return namespace.getByName(roomID).mailCount();
  };
  const connectHost = async () => (await mf.dispatchFetch(`https://squad.example.test/v1/mobile-relays/${roomID}/host`, { headers: { ...auth, upgrade: "websocket", "x-squad-mailbox": "1" } })).webSocket;
  return { mf, leave, leaveWith, takeBack, held, connectHost, switchOff: () => mf.setOptions(options({ SQUAD_MAILBOX: "off" })) };
}

test("mail older than the mailbox's time is deleted by its alarm, with no request needed", async () => {
  const persist = await mkdtemp(join(tmpdir(), "squad-mailbox-clock-"));
  const relay = await ownRelay({ SQUAD_MAILBOX_TTL_MS: "1500" }, persist);
  try {
    assert.equal(await relay.leave("a"), 202); assert.equal(await relay.leave("b"), 202);
    assert.equal(await relay.held(), 2);
    await new Promise(resolve => setTimeout(resolve, 3000));
    assert.equal(await relay.held(), 0, "the alarm deleted both");
  } finally { await relay.mf.dispose(); await rm(persist, { recursive: true, force: true }); }
});

test("switched off, a room deletes what it held when its computer connects", async () => {
  const persist = await mkdtemp(join(tmpdir(), "squad-mailbox-off-"));
  const relay = await ownRelay({}, persist);
  try {
    assert.equal(await relay.leave("a"), 202);
    assert.equal(await relay.held(), 1);
    await relay.switchOff();
    assert.equal(await relay.held(), 1, "kept until something wakes the room");
    assert.equal(await relay.leave("b"), 404, "new mail is refused like a relay without a mailbox");
    const host = await relay.connectHost(); assert.ok(host); host.accept();
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(await relay.held(), 0, "connecting deleted it, unsent");
    host.close();
  } finally { await relay.mf.dispose(); await rm(persist, { recursive: true, force: true }); }
});

test("the mailbox's rate limit holds whatever is taken back", async () => {
  const persist = await mkdtemp(join(tmpdir(), "squad-mailbox-rate-"));
  const relay = await ownRelay({}, persist);
  try {
    for (let index = 0; index < 100; index++) assert.equal(await relay.leave(`r${index}`), 202);
    const full = await relay.leaveWith("r100");
    assert.equal(full.status, 429); assert.equal((full.json as unknown as { error: { code: string } }).error.code, "mailbox_full");
    for (let index = 0; index < 50; index++) assert.equal(await relay.takeBack(`r${index}`), 200);
    for (let index = 101; index < 120; index++) assert.equal(await relay.leave(`r${index}`), 202, `attempt ${index + 1} of the minute`);
    const busy = await relay.leaveWith("r120");
    assert.equal(busy.status, 429, "the 121st attempt in a minute is refused, though there is room");
    assert.equal((busy.json as unknown as { error: { code: string } }).error.code, "mailbox_busy");
    assert.equal(await relay.held(), 69);
  } finally { await relay.mf.dispose(); await rm(persist, { recursive: true, force: true }); }
});
