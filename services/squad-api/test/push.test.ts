import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createDecipheriv, createHash, generateKeyPairSync, hkdfSync, randomBytes, randomUUID, verify } from "node:crypto";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createMobileService } from "../../../server/mobile/service.mjs";
import { createMobileRelay } from "../../../server/mobile/relay.mjs";
import { createPushNotifier } from "../../../server/mobile/push.mjs";
import { openPacket, sealPacket } from "../../../server/mobile/protocol.mjs";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { apnsPayload, providerToken, PushUnavailable, resetProviderToken, sendToApple, type PushRequest } from "../src/push.ts";

// One P-256 key the way Apple hands it out (a PKCS#8 .p8), made for the test.
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const apns = { APNS_KEY_ID: "ABCDE12345", APNS_TEAM_ID: "J59GX2DRN2", APNS_PRIVATE_KEY: pem, APNS_TOPIC: "ai.autohand.squad.mobile" };
const sealed = Buffer.from("opaque sealed bytes the Worker cannot read, long enough").toString("base64");
const request = (kind: PushRequest["kind"] = "permission"): PushRequest => ({ kind, pushID: randomUUID(), cardID: "permission:req-1", thread: "a1b2c3d4e5f60718", sealed });

function verifiedClaims(jwt: string) {
  const [header, claims, signature] = jwt.split(".");
  // JOSE ES256 is the raw r||s signature (ieee-p1363), not DER.
  assert.ok(verify("sha256", Buffer.from(`${header}.${claims}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url")), "the provider token verifies with the key's public half");
  return { header: JSON.parse(Buffer.from(header, "base64url").toString()), claims: JSON.parse(Buffer.from(claims, "base64url").toString()) };
}

test("the payload Apple receives carries fixed words, opaque ids and the sealed part only", () => {
  const payload = apnsPayload(request(), "computer-1") as { aps: Record<string, unknown>; squad: Record<string, unknown> };
  assert.deepEqual(payload.aps.alert, { title: "Squad", body: "A member is asking for permission." });
  assert.equal(payload.aps.category, "SQUAD_PERMISSION");
  assert.equal(payload.aps["interruption-level"], "time-sensitive");
  assert.equal(payload.aps["mutable-content"], 1);
  assert.equal(payload.aps["thread-id"], "a1b2c3d4e5f60718");
  assert.deepEqual(Object.keys(payload.squad).sort(), ["cardID", "computerID", "kind", "pushID", "sealed", "v"]);
  const reply = apnsPayload({ ...request("reply"), cardID: undefined }, "computer-1") as { aps: Record<string, unknown>; squad: Record<string, unknown> };
  assert.equal(reply.aps["interruption-level"], "active", "only a permission question breaks through Focus as time-sensitive");
  assert.equal("cardID" in reply.squad, false);
});

test("a provider token is ES256 over team and time, reused, and refused without a key", async () => {
  resetProviderToken();
  const first = await providerToken(apns, 1_000_000);
  const { header, claims } = verifiedClaims(first);
  assert.deepEqual(header, { alg: "ES256", kid: "ABCDE12345" });
  assert.deepEqual(claims, { iss: "J59GX2DRN2", iat: 1_000_000 });
  assert.equal(await providerToken(apns, 1_000_000 + 39 * 60), first, "reused inside 40 minutes");
  assert.notEqual(await providerToken(apns, 1_000_000 + 41 * 60), first, "minted again after 40 minutes");
  await assert.rejects(providerToken({ ...apns, APNS_PRIVATE_KEY: undefined }), PushUnavailable);
  await assert.rejects(providerToken({ ...apns, APNS_KEY_ID: "short" }), PushUnavailable);
});

test("sending picks Apple's host per token, names the topic, and reports a gone token", async () => {
  resetProviderToken();
  const seen: { url: string; headers: Headers; body: string }[] = [];
  const answer = (status: number, reason?: string) => async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(url), headers: new Headers(init?.headers), body: String(init?.body) });
    return new Response(reason ? JSON.stringify({ reason }) : null, { status, headers: { "apns-id": "11111111-2222-3333-4444-555555555555" } });
  };
  const sandbox = await sendToApple(apns, { token: "ab".repeat(32), environment: "sandbox" }, request(), "computer-1", answer(200) as typeof fetch);
  assert.equal(sandbox.status, 200); assert.equal(sandbox.gone, false);
  assert.equal(seen[0].url, `https://api.sandbox.push.apple.com/3/device/${"ab".repeat(32)}`);
  assert.equal(seen[0].headers.get("apns-topic"), "ai.autohand.squad.mobile");
  assert.equal(seen[0].headers.get("apns-push-type"), "alert");
  assert.equal(seen[0].headers.get("apns-priority"), "10");
  verifiedClaims(seen[0].headers.get("authorization")!.replace(/^bearer /, ""));
  assert.equal(JSON.parse(seen[0].body).squad.computerID, "computer-1");

  const production = await sendToApple(apns, { token: "cd".repeat(32), environment: "production" }, request(), "computer-1", answer(410, "Unregistered") as typeof fetch);
  assert.equal(seen[1].url.startsWith("https://api.push.apple.com/3/device/"), true);
  assert.equal(production.gone, true, "410 Unregistered: forget the token");
  assert.equal((await sendToApple(apns, { token: "cd".repeat(32), environment: "production" }, request(), "c", answer(400, "BadDeviceToken") as typeof fetch)).gone, true);
  assert.equal((await sendToApple(apns, { token: "cd".repeat(32), environment: "production" }, request(), "c", answer(429, "TooManyRequests") as typeof fetch)).gone, false);

  // A provider token Apple calls expired is minted again, once.
  seen.length = 0;
  let calls = 0;
  const expiredOnce = (async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(url), headers: new Headers(init?.headers), body: "" });
    return ++calls === 1 ? new Response(JSON.stringify({ reason: "ExpiredProviderToken" }), { status: 403 }) : new Response(null, { status: 200 });
  }) as typeof fetch;
  assert.equal((await sendToApple(apns, { token: "ab".repeat(32), environment: "sandbox" }, request(), "c", expiredOnce)).status, 200);
  assert.equal(seen.length, 2);
});

// The routes, on the Worker as deployed, with Apple faked at its own hosts.
let runtime: Miniflare, alice = "", bob = "";
const apiName = "squad-push-test";
async function call(path: string, method = "GET", value?: unknown, session = alice) {
  const response = await runtime.dispatchFetch(`https://squad.example.test${path}`, {
    method, headers: { ...(session ? { authorization: `Bearer ${session}`, "x-autohand-identity": session === bob ? "identity-bob" : "identity-alice" } : {}), ...(value === undefined ? {} : { "content-type": "application/json" }) },
    ...(value === undefined ? {} : { body: JSON.stringify(value) }),
  });
  return { status: response.status, json: await response.json<{ success: boolean; data: Record<string, unknown>; error?: { code: string } }>() };
}

before(async () => {
  const bundle = await build({ entryPoints: ["src/index.ts"], bundle: true, write: false, format: "esm", platform: "browser", target: "es2024", external: ["cloudflare:workers"] });
  // Fake APNs: accepts token ab…, says 410 Unregistered for dd…, and refuses
  // anything that is not shaped the way Apple requires.
  runtime = new Miniflare(convertV4MiniflareOptions({ workers: [{ name: apiName, modules: true, script: bundle.outputFiles[0].text,
    compatibilityDate: "2026-10-27", d1Databases: ["DB"], r2Buckets: ["MEMORY", "RELEASES"],
    durableObjects: { MOBILE_RELAYS: { className: "MobileRelay", useSQLite: true } },
    bindings: { IDENTITY_ORIGIN: "https://api.autohand.ai", WEB_ORIGIN: "https://squad.example.test", RELEASE_PUBLISHER_TOKEN: "fixture", ...apns },
    outboundService: "outside",
  }, { name: "outside", modules: true, compatibilityDate: "2026-10-27", kvNamespaces: ["CAPTURE"], script: `export default {async fetch(request, env) {
    const url=new URL(request.url);
    if(url.hostname==='api.sandbox.push.apple.com'||url.hostname==='api.push.apple.com'){
      const body=await request.json();
      const shaped=request.method==='POST'&&request.headers.get('apns-topic')==='ai.autohand.squad.mobile'&&request.headers.get('apns-push-type')==='alert'
        &&/^bearer [A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$/.test(request.headers.get('authorization')||'')&&body.aps.category&&body.squad.sealed;
      if(!shaped)return Response.json({reason:'BadPayload'},{status:400});
      if(url.pathname.endsWith('/'+'dd'.repeat(32)))return Response.json({reason:'Unregistered',timestamp:Date.now()},{status:410});
      await env.CAPTURE.put(request.headers.get('apns-id'),JSON.stringify({host:url.hostname,path:url.pathname,priority:request.headers.get('apns-priority'),body}));
      return new Response(null,{status:200,headers:{'apns-id':request.headers.get('apns-id')}});
    }
    const value=request.headers.get('authorization');
    const who=value?.replace('Bearer identity-','');
    if(!['alice','bob'].includes(who))return Response.json({success:false},{status:401});
    return Response.json({success:true,profile:{id:who,email:who+'@example.test',name:who,status:'active'}});
  }}` }] }));
  const db = await runtime.getD1Database("DB", apiName);
  for (const name of (await readdir("migrations")).filter(name => name.endsWith(".sql")).sort()) {
    const migration = await readFile(`migrations/${name}`, "utf8");
    await db.batch(migration.split(";").filter(sql => sql.trim()).map(sql => db.prepare(sql)));
  }
  alice = String((await call("/v1/auth/exchange", "POST", { identityToken: "identity-alice", deviceName: "Alice computer" }, "")).json.data.token);
  bob = String((await call("/v1/auth/exchange", "POST", { identityToken: "identity-bob", deviceName: "Bob computer" }, "")).json.data.token);
});
after(async () => { await runtime?.dispose(); });

test("a computer registers its phone's token and pushes to it; gone tokens, revoked phones and floods stop", async () => {
  const room = String((await call("/v1/mobile-relays", "POST", { computerID: "push-computer", actorID: "alice", ownerScope: "b".repeat(64) })).json.data.roomID);
  const phone = randomUUID(), stranger = randomUUID();
  const token = { token: "ab".repeat(32), environment: "sandbox" };
  const push = (device = phone, kind = "permission", session = alice) => call(`/v1/mobile-relays/${room}/devices/${device}/push`, "POST", { kind, pushID: randomUUID(), cardID: "permission:req-1", thread: "a1b2c3d4e5f60718", sealed }, session);

  assert.equal((await call(`/v1/mobile-relays/${room}/devices/${stranger}/push-token`, "PUT", token)).status, 404, "only a phone this computer paired");
  const grant = await call(`/v1/mobile-relays/${room}/devices/grants`, "POST", { grants: [{ deviceID: phone, hash: createHash("sha256").update("grant").digest("hex") }] });
  assert.equal(grant.status, 200);
  assert.equal((await push()).json.error?.code, "push_not_registered", "no token yet");
  const registered = await call(`/v1/mobile-relays/${room}/devices/${phone}/push-token`, "PUT", token);
  assert.equal(registered.status, 200); assert.equal(registered.json.data.environment, "sandbox");

  const sent = await push();
  assert.equal(sent.status, 200, JSON.stringify(sent.json)); assert.equal(sent.json.data.sent, true);
  assert.equal((await push(phone, "permission", bob)).status, 404, "another account cannot reach this route");
  assert.equal((await call(`/v1/mobile-relays/${room}/devices/${phone}/push`, "POST", { kind: "permission", pushID: randomUUID(), thread: "a1b2c3d4e5f60718", sealed, title: "Phishing text" })).status, 400,
    "the computer cannot add visible words");

  // Ten a minute per phone, then 429.
  let last = 0;
  for (let index = 0; index < 10; index++) last = (await push()).status;
  assert.equal(last, 429);

  // Apple says the token is gone: forgotten, and the computer is told.
  const other = randomUUID();
  await call(`/v1/mobile-relays/${room}/devices/grants`, "POST", { grants: [{ deviceID: other, hash: createHash("sha256").update("grant-2").digest("hex") }] });
  await call(`/v1/mobile-relays/${room}/devices/${other}/push-token`, "PUT", { token: "dd".repeat(32), environment: "production" });
  const gone = await push(other);
  assert.equal(gone.status, 410); assert.equal(gone.json.error?.code, "push_token_gone");
  assert.equal((await push(other)).json.error?.code, "push_not_registered");

  // Revoking the phone takes its token too.
  assert.equal((await call(`/v1/mobile-relays/${room}/devices/${phone}`, "DELETE")).status, 200);
  assert.equal((await call(`/v1/mobile-relays/${room}/devices/${phone}/push-token`, "PUT", token)).status, 404);
  const db = await runtime.getD1Database("DB", apiName);
  assert.equal((await db.prepare("SELECT COUNT(*) AS total FROM mobile_push_tokens WHERE device_id=?").bind(phone).first<{ total: number }>())?.total, 0);
});

// The computer's own code end to end: a phone registers its token over the
// relay, a member asks permission, and Apple receives only ciphertext that
// the phone's notification key opens.
test("a permission question reaches Apple sealed for the phone that is away, and not for one on screen", async () => {
  const directory = await mkdtemp(join(tmpdir(), "squad-push-client-"));
  const baseUrl = (await runtime.ready).origin, events = new EventEmitter();
  let relay: ReturnType<typeof createMobileRelay> | undefined, offset = 0;
  const service = await createMobileService({ directory, computerName: "Push computer", assertCurrent: async () => {}, execute: async () => ({}),
    beforeApprove: (input: { pairingID: string; deviceID: string }) => relay?.approve(input),
    afterPushToken: async (id: string) => relay!.registerPush(id) });
  const notifier = createPushNotifier({ service, events, deliver: (id: string, request: unknown) => relay!.push(id, request), memberName: async () => "Mara", now: () => Date.now() + offset });
  try {
    relay = createMobileRelay({ service, identity: () => ({ token: "identity-alice", actorID: "alice" }), ownerScope: "d".repeat(64), baseUrl });
    await relay.start(); assert.equal(relay.status().connected, true, relay.status().error);
    const offer = await service.createOffer(metadata => relay!.offer(metadata));
    const deviceID = randomUUID(), key = randomBytes(32), pairKey = Buffer.from(offer.secret, "base64");
    const send = async (command: string, parameters: Record<string, unknown> = {}, pair = false) => {
      const packet = sealPacket({ command, parameters, issuedAt: Date.now() / 1000 }, pair ? pairKey : key, { kind: pair ? "pair" : "device", peerID: pair ? offer.pairingID : deviceID, computerID: service.computerID, requestID: randomUUID() }, "request");
      const response = await fetch(offer.endpoint + "/v1/mobile", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ relayToken: offer.relayToken, packet }) });
      assert.equal(response.status, 200); return openPacket(await response.json(), pair ? pairKey : key, "response");
    };
    await send("pair.claim", { deviceID, deviceName: "Phone", deviceKey: key.toString("base64") }, true);
    await service.approve(offer.pairingID, service.status().pending.code);
    const registered = await send("push.register", { token: "ab".repeat(32), environment: "sandbox" });
    assert.deepEqual(registered.data, { registered: true, delivery: "relay" }, JSON.stringify(registered));
    const capture = await runtime.getKVNamespace("CAPTURE", "outside");
    const earlier = new Set((await capture.list()).keys.map(key => key.name));
    const fresh = async () => (await capture.list()).keys.filter(key => !earlier.has(key.name));
    const captured = async () => (await fresh()).length;

    // On screen (it just reached the computer): the phone shows the card itself.
    events.emit("permission.pending", { memberId: "mara", runId: "run-1", requestId: "req-on-screen", tool: "run_command", description: "npm test -- --secret-flag" });
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(await captured(), 0, "no push to a phone that is open");

    offset = 60_000; // A minute later the phone is in a pocket.
    events.emit("permission.pending", { memberId: "mara", runId: "run-1", requestId: "req-away", tool: "run_command", description: "npm test -- --secret-flag" });
    const deadline = Date.now() + 5000;
    while (await captured() < 1) { assert.ok(Date.now() < deadline, "the push reached fake APNs"); await new Promise(resolve => setTimeout(resolve, 50)); }
    const [{ name: apnsID }] = await fresh();
    const delivered = JSON.parse((await capture.get(apnsID))!);
    assert.equal(delivered.host, "api.sandbox.push.apple.com");
    const clear = JSON.stringify(delivered.body);
    assert.equal(/Mara|npm test|secret-flag|run_command/.test(clear), false, "no name, tool or command in what Apple sees");
    assert.equal(delivered.body.squad.cardID, "permission:req-away");
    assert.equal(delivered.body.squad.computerID, service.computerID);

    // The phone derives the same key from its device key and opens it.
    const notificationKey = Buffer.from(hkdfSync("sha256", key, Buffer.alloc(0), Buffer.from("autohand-squad.mobile/1/push"), 32));
    const bytes = Buffer.from(delivered.body.squad.sealed, "base64");
    const decipher = createDecipheriv("aes-256-gcm", notificationKey, bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(`autohand-squad.push/1/${service.computerID}/${delivered.body.squad.pushID}`)); decipher.setAuthTag(bytes.subarray(-16));
    const opened = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString());
    assert.deepEqual(opened, { kind: "permission", memberID: "mara", cardID: "permission:req-away", title: "Mara", subtitle: "Asks to run a command", body: "npm test -- --secret-flag" });

    events.emit("permission.pending", { memberId: "mara", runId: "run-1", requestId: "req-away", tool: "run_command", description: "again" });
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(await captured(), 1, "one request, one notification");

    // Notifications turned off on the phone: the relay forgets the token.
    assert.deepEqual((await send("push.register", { token: null })).data, { registered: false, delivery: "off" });
    assert.equal(service.pushTarget(deviceID), undefined);
  } finally { notifier.close(); relay?.close(); await rm(directory, { recursive: true, force: true }); }
});
