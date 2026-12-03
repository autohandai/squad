import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { readFile, readdir } from "node:fs/promises";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { activityPayload, activityPushSchema, activityStages, activityTokenSchema, type ActivityPush } from "../src/activity-push.ts";

// Live Activity pushes (ADR-0329): what Apple receives, and the routes on the
// Worker as deployed with Apple faked at its own hosts.
const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const apns = { APNS_KEY_ID: "ABCDE12345", APNS_TEAM_ID: "J59GX2DRN2", APNS_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), APNS_TOPIC: "ai.autohand.squad.mobile" };
const key = "0123456789abcdef0123456789abcdef";
const update = (extra: Partial<ActivityPush> = {}): ActivityPush => ({ pushID: randomUUID(), event: "update", key, priority: 5, staleAt: 1_796_381_100,
  state: { phase: "working", stage: "testing", stepsDone: 2, stepsTotal: 5, startedAt: 1_796_380_800 }, ...extra });

test("the payload is a state, a stage from the list, counts and times; words are fixed", () => {
  const plain = activityPayload(update(), 1_796_380_900).aps as Record<string, unknown>;
  assert.deepEqual(plain, { timestamp: 1_796_380_900, event: "update", "content-state": { phase: "working", stage: "testing", stepsDone: 2, stepsTotal: 5, startedAt: 1_796_380_800 }, "stale-date": 1_796_381_100 });
  const start = activityPayload(update({ event: "start", priority: 10 }), 1).aps as Record<string, unknown>;
  assert.equal(start["attributes-type"], "SquadActivityAttributes");
  assert.deepEqual(start.attributes, { key }, "the activity's fixed part is the member's hash, nothing else");
  assert.deepEqual(start.alert, { title: "Squad", body: "A member started working." });
  const waiting = activityPayload(update({ priority: 10, state: { phase: "waiting", stage: "testing", startedAt: 5 } }), 1).aps as Record<string, unknown>;
  assert.deepEqual(waiting.alert, { title: "Squad", body: "A member is waiting for you.", sound: "default" }, "a wait lights the screen");
  const end = activityPayload(update({ event: "end", priority: 10, staleAt: undefined, dismissAt: 900, state: { phase: "done", stage: "writing", startedAt: 5, endedAt: 600 } }), 1).aps as Record<string, unknown>;
  assert.equal(end["dismissal-date"], 900); assert.equal("alert" in end, false);
});

test("a computer cannot send a name, a sentence or an unknown word", () => {
  assert.ok(activityPushSchema.safeParse(update()).success);
  assert.equal(activityPushSchema.safeParse({ ...update(), title: "Mara is done" }).success, false);
  assert.equal(activityPushSchema.safeParse(update({ state: { phase: "working", stage: "Fix the Acme billing bug" as never, startedAt: 5 } })).success, false);
  assert.equal(activityPushSchema.safeParse(update({ state: { phase: "working", stage: "testing", startedAt: 5, name: "Mara" } as never })).success, false);
  assert.equal(activityPushSchema.safeParse(update({ key: "mara" })).success, false);
  assert.equal(activityStages.length, 10);
  assert.ok(activityTokenSchema.safeParse({ purpose: `activity:${key}`, token: "ab".repeat(80), environment: "production" }).success);
  assert.equal(activityTokenSchema.safeParse({ purpose: "alert", token: "ab".repeat(80), environment: "production" }).success, false);
});

let runtime: Miniflare, alice = "", bob = "";
const apiName = "squad-activity-test";
async function call(path: string, method = "GET", value?: unknown, session = alice) {
  const response = await runtime.dispatchFetch(`https://squad.example.test${path}`, {
    method, headers: { ...(session ? { authorization: `Bearer ${session}`, "x-autohand-identity": session === bob ? "identity-bob" : "identity-alice" } : {}), ...(value === undefined ? {} : { "content-type": "application/json" }) },
    ...(value === undefined ? {} : { body: JSON.stringify(value) }),
  });
  return { status: response.status, json: await response.json<{ success: boolean; data: Record<string, unknown>; error?: { code: string } }>() };
}

before(async () => {
  const bundle = await build({ entryPoints: ["src/index.ts"], bundle: true, write: false, format: "esm", platform: "browser", target: "es2024", external: ["cloudflare:workers"] });
  // Fake APNs: takes Live Activity pushes shaped as Apple requires, says 410 for token dd….
  runtime = new Miniflare(convertV4MiniflareOptions({ workers: [{ name: apiName, modules: true, script: bundle.outputFiles[0].text,
    compatibilityDate: "2026-10-27", d1Databases: ["DB"], r2Buckets: ["MEMORY", "RELEASES"],
    durableObjects: { MOBILE_RELAYS: { className: "MobileRelay", useSQLite: true } },
    bindings: { IDENTITY_ORIGIN: "https://api.autohand.ai", WEB_ORIGIN: "https://squad.example.test", RELEASE_PUBLISHER_TOKEN: "fixture", ...apns },
    outboundService: "outside",
  }, { name: "outside", modules: true, compatibilityDate: "2026-10-27", kvNamespaces: ["CAPTURE"], script: `export default {async fetch(request, env) {
    const url=new URL(request.url);
    if(url.hostname==='api.sandbox.push.apple.com'||url.hostname==='api.push.apple.com'){
      const body=await request.json();
      const shaped=request.method==='POST'&&request.headers.get('apns-topic')==='ai.autohand.squad.mobile.push-type.liveactivity'&&request.headers.get('apns-push-type')==='liveactivity'
        &&/^bearer [A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$/.test(request.headers.get('authorization')||'')&&body.aps.timestamp&&body.aps.event&&body.aps['content-state'];
      if(!shaped)return Response.json({reason:'BadPayload'},{status:400});
      if(url.pathname.endsWith('/'+'dd'.repeat(40)))return Response.json({reason:'Unregistered',timestamp:Date.now()},{status:410});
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

test("a computer registers activity tokens and Apple gets start, update and end on the right token", async () => {
  const room = String((await call("/v1/mobile-relays", "POST", { computerID: "activity-computer", actorID: "alice", ownerScope: "c".repeat(64) })).json.data.roomID);
  const phone = randomUUID(), stranger = randomUUID(), base = `/v1/mobile-relays/${room}/devices`;
  const startToken = { purpose: "activity-start", token: "ab".repeat(40), environment: "sandbox" };
  const liveToken = { purpose: `activity:${key}`, token: "cd".repeat(60), environment: "sandbox" };
  assert.equal((await call(`${base}/${stranger}/activity-token`, "PUT", startToken)).status, 404, "only a phone this computer paired");
  assert.equal((await call(`${base}/grants`, "POST", { grants: [{ deviceID: phone, hash: createHash("sha256").update("grant").digest("hex") }] })).status, 200);
  assert.equal((await call(`${base}/${phone}/activity`, "POST", update({ event: "start", priority: 10 }))).json.error?.code, "push_not_registered");
  assert.equal((await call(`${base}/${phone}/activity-token`, "PUT", startToken)).status, 200);

  const outside = await runtime.getKVNamespace("CAPTURE", "outside");
  const captured = async (pushID: string) => JSON.parse(String(await outside.get(pushID))) as { host: string; path: string; priority: string; body: { aps: Record<string, unknown> } };
  const start = update({ event: "start", priority: 10 });
  const started = await call(`${base}/${phone}/activity`, "POST", start);
  assert.equal(started.status, 200, JSON.stringify(started.json));
  let seen = await captured(start.pushID);
  assert.equal(seen.host, "api.sandbox.push.apple.com"); assert.equal(seen.path, `/3/device/${startToken.token}`); assert.equal(seen.priority, "10");
  assert.equal(seen.body.aps.event, "start"); assert.deepEqual(seen.body.aps.attributes, { key });

  // No token for that activity yet: an update has nowhere to go.
  assert.equal((await call(`${base}/${phone}/activity`, "POST", update())).json.error?.code, "push_not_registered");
  assert.equal((await call(`${base}/${phone}/activity-token`, "PUT", liveToken)).status, 200);
  const step = update();
  assert.equal((await call(`${base}/${phone}/activity`, "POST", step)).status, 200);
  seen = await captured(step.pushID);
  assert.equal(seen.path, `/3/device/${liveToken.token}`); assert.equal(seen.priority, "5");
  assert.deepEqual(seen.body.aps["content-state"], step.state);

  assert.equal((await call(`${base}/${phone}/activity`, "POST", update(), bob)).status, 404, "another account cannot reach this route");
  assert.equal((await call(`${base}/${phone}/activity`, "POST", { ...update(), title: "Mara is done" })).status, 400, "the computer cannot add words");

  // The result ends the activity and its token is forgotten.
  const end = update({ event: "end", priority: 10, staleAt: undefined, dismissAt: 1_796_381_400, state: { phase: "done", stage: "writing", startedAt: 1_796_380_800, endedAt: 1_796_381_100 } });
  assert.equal((await call(`${base}/${phone}/activity`, "POST", end)).status, 200);
  assert.equal((await captured(end.pushID)).body.aps["dismissal-date"], 1_796_381_400);
  assert.equal((await call(`${base}/${phone}/activity`, "POST", update())).json.error?.code, "push_not_registered");

  // Apple says a token is gone: forgotten, and the computer is told.
  const other = "f".repeat(32);
  await call(`${base}/${phone}/activity-token`, "PUT", { purpose: `activity:${other}`, token: "dd".repeat(40), environment: "production" });
  const gone = await call(`${base}/${phone}/activity`, "POST", update({ key: other }));
  assert.equal(gone.status, 410); assert.equal(gone.json.error?.code, "push_token_gone");
  assert.equal((await call(`${base}/${phone}/activity`, "POST", update({ key: other }))).json.error?.code, "push_not_registered");

  // Live Activities turned off on the phone: the start token goes.
  assert.equal((await call(`${base}/${phone}/activity-token`, "PUT", { purpose: "activity-start", token: null })).json.data.registered, false);
  assert.equal((await call(`${base}/${phone}/activity`, "POST", update({ event: "start", priority: 10 }))).json.error?.code, "push_not_registered");

  // Twenty a minute per phone, then 429; notifications keep their own allowance.
  await call(`${base}/${phone}/activity-token`, "PUT", liveToken);
  let last = 0, sent = 0;
  for (let index = 0; index < 22 && last !== 429; index++) { last = (await call(`${base}/${phone}/activity`, "POST", update())).status; if (last === 200) sent += 1; }
  assert.equal(last, 429); assert.ok(sent >= 15 && sent <= 20, `sent ${sent} before the limit`);

  // Revoking the phone takes its activity tokens too.
  assert.equal((await call(`${base}/${phone}`, "DELETE")).status, 200);
  const db = await runtime.getD1Database("DB", apiName);
  assert.equal((await db.prepare("SELECT COUNT(*) AS total FROM mobile_activity_tokens WHERE device_id=?").bind(phone).first<{ total: number }>())?.total, 0);
});
