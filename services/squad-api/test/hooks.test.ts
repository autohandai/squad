// Public webhook addresses (ADR-0349): the secret is the only way in, a
// computer collects only its own events, one at a time and once, and what
// arrives is bounded.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createHash, randomBytes } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { MAX_EVENTS_PER_DAY, MAX_WAITING_EVENTS, cleanHookEvents } from "../src/hooks.ts";

let runtime: Miniflare, alice = "", bob = "";
const apiName = "squad-hooks-test";
async function call(path: string, method = "GET", value?: unknown, session = alice) {
  const response = await runtime.dispatchFetch(`https://squad.example.test${path}`, {
    method, headers: { ...(session ? { authorization: `Bearer ${session}`, "x-autohand-identity": session === bob ? "identity-bob" : "identity-alice" } : {}), ...(value === undefined ? {} : { "content-type": "application/json" }) },
    ...(value === undefined ? {} : { body: JSON.stringify(value) }),
  });
  return { status: response.status, json: await response.json<any>() };
}
const send = (path: string, body: string | Uint8Array, headers: Record<string, string> = {}, method = "POST") => runtime.dispatchFetch(`https://squad.example.test${path}`, { method, headers: { "content-type": "application/json", ...headers }, ...(method === "GET" ? {} : { body }) });
const make = async (kind = "webhook", session = alice) => {
  const id = randomBytes(16).toString("hex"), secret = randomBytes(32).toString("base64url");
  const saved = await call(`/v1/hooks/${id}`, "PUT", { secretHash: createHash("sha256").update(secret).digest("hex"), kind }, session);
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  return { id, secret, path: `/v1/hooks/${id}/${secret}` };
};
const collect = async (ids: string[], session = alice) => (await call("/v1/hooks/collect", "POST", { ids }, session)).json.data;
const db = () => runtime.getD1Database("DB", apiName);

before(async () => {
  const bundle = await build({ entryPoints: ["src/index.ts"], bundle: true, write: false, format: "esm", platform: "browser", target: "es2024", external: ["cloudflare:workers"] });
  runtime = new Miniflare(convertV4MiniflareOptions({ workers: [{ name: apiName, modules: true, script: bundle.outputFiles[0].text,
    compatibilityDate: "2026-10-27", d1Databases: ["DB", "MARKETPLACE"], r2Buckets: ["MEMORY", "RELEASES"],
    durableObjects: { MOBILE_RELAYS: { className: "MobileRelay", useSQLite: true } },
    bindings: { IDENTITY_ORIGIN: "https://api.autohand.ai", WEB_ORIGIN: "https://squad.example.test", RELEASE_PUBLISHER_TOKEN: "fixture" },
    outboundService: "hooks-identity-fixture",
  }, { name: "hooks-identity-fixture", modules: true, compatibilityDate: "2026-10-27", script: `export default {async fetch(request) {
    const who=request.headers.get('authorization')?.replace('Bearer identity-','');
    if(!['alice','bob'].includes(who))return Response.json({success:false},{status:401});
    return Response.json({success:true,profile:{id:who,email:who+'@example.test',name:who,status:'active'}});
  }}` }] }));
  const database = await db();
  for (const name of (await readdir("migrations")).filter(name => name.endsWith(".sql")).sort()) {
    const migration = await readFile(`migrations/${name}`, "utf8");
    await database.batch(migration.split(";").filter(sql => sql.trim()).map(sql => database.prepare(sql)));
  }
  alice = (await call("/v1/auth/exchange", "POST", { identityToken: "identity-alice", deviceName: "Alice" }, "")).json.data.token;
  bob = (await call("/v1/auth/exchange", "POST", { identityToken: "identity-bob", deviceName: "Bob" }, "")).json.data.token;
});
after(async () => { await runtime?.dispose(); });

test("only the exact address is accepted and every miss answers alike", async () => {
  const hook = await make();
  const wrong = [`/v1/hooks/${hook.id}/${randomBytes(32).toString("base64url")}`, `/v1/hooks/${randomBytes(16).toString("hex")}/${hook.secret}`];
  const answers = await Promise.all(wrong.map(async path => { const response = await send(path, "{}"); return [response.status, (await response.json<any>()).error]; }));
  assert.deepEqual(answers[0], answers[1]); assert.equal(answers[0][0], 404);
  assert.notEqual((await send(hook.path, "", {}, "GET")).status, 202);
  assert.equal((await send(hook.path, "{}", { origin: "https://evil.example" })).status, 403, "a web page cannot post to it");
  assert.equal((await call("/v1/hooks/collect", "POST", { ids: [hook.id] }, "")).status, 401);
  const stored = JSON.stringify((await (await db()).prepare("SELECT * FROM hooks").all()).results);
  assert.equal(stored.includes(hook.secret), false, "the secret itself is not stored");
});

test("the body and signature headers arrive unchanged, oldest first, one per address, and are deleted when done", async () => {
  const hook = await make("github"), other = await make();
  const first = '\ufeff{ "text":"Ngā mihi",\r\n "n": 1.0 }';
  assert.equal((await send(hook.path, new TextEncoder().encode(first), { "x-github-event": "push", "x-github-delivery": "d1", "x-hub-signature-256": "sha256=abc", cookie: "private", authorization: "Bearer x" })).status, 202);
  assert.equal((await send(hook.path, "{}", { "x-github-delivery": "d1" })).status, 202, "a retry is accepted");
  await send(hook.path, '{"n":2}', { "x-github-delivery": "d2" }); await send(other.path, '{"other":true}');
  const waiting = await collect([hook.id, other.id]);
  assert.equal(waiting.events.length, 2);
  const event = waiting.events.find((item: any) => item.hookId === hook.id);
  assert.equal(event.body, first); assert.deepEqual(event.headers, { "content-type": "application/json", "x-github-event": "push", "x-github-delivery": "d1", "x-hub-signature-256": "sha256=abc" });
  assert.equal((await collect([hook.id])).events[0].id, event.id, "it waits until the computer says it is done");
  await call(`/v1/hooks/events/${event.id}`, "DELETE");
  const next = (await collect([hook.id])).events[0]; assert.equal(next.body, '{"n":2}');
  await call(`/v1/hooks/events/${next.id}`, "DELETE"); assert.deepEqual((await collect([hook.id])).events, [], "the retry did not become a second event");
});

test("another account can neither read, finish, replace nor remove an address", async () => {
  const hook = await make(); await send(hook.path, '{"mine":true}');
  const event = (await collect([hook.id])).events[0];
  assert.deepEqual(await collect([hook.id], bob), { events: [], missing: [hook.id] });
  await call(`/v1/hooks/events/${event.id}`, "DELETE", undefined, bob); await call(`/v1/hooks/${hook.id}`, "DELETE", undefined, bob);
  assert.equal((await call(`/v1/hooks/${hook.id}`, "PUT", { secretHash: "a".repeat(64), kind: "webhook" }, bob)).status, 409);
  assert.equal((await collect([hook.id])).events[0].id, event.id); assert.equal((await send(hook.path, "{}")).status, 202);
});

test("a new secret stops the old address and drops what it received; removing stops it", async () => {
  const hook = await make(); await send(hook.path, '{"old":true}');
  const secret = randomBytes(32).toString("base64url");
  const same = () => call(`/v1/hooks/${hook.id}`, "PUT", { secretHash: createHash("sha256").update(secret).digest("hex"), kind: "webhook" });
  assert.equal((await same()).status, 200);
  assert.equal((await send(hook.path, "{}")).status, 404); assert.deepEqual((await collect([hook.id])).events, []);
  assert.equal((await send(`/v1/hooks/${hook.id}/${secret}`, "{}")).status, 202);
  await same(); assert.equal((await collect([hook.id])).events.length, 1, "saving the same secret again loses nothing");
  await call(`/v1/hooks/${hook.id}`, "DELETE"); assert.equal((await send(`/v1/hooks/${hook.id}/${secret}`, "{}")).status, 404);
  assert.deepEqual(await collect([hook.id]), { events: [], missing: [hook.id] });
});

test("Slack's address check is answered at once and starts nothing", async () => {
  const slack = await make("slack"), plain = await make();
  const check = JSON.stringify({ type: "url_verification", challenge: "word-123" });
  const answer = await send(slack.path, check); assert.equal(answer.status, 200); assert.equal(await answer.text(), "word-123");
  assert.equal((await send(plain.path, check)).status, 202, "only a Slack address repeats it");
  assert.deepEqual((await collect([slack.id])).events, []);
  const event = JSON.stringify({ type: "event_callback", event_id: "Ev1" });
  await send(slack.path, event); await send(slack.path, event);
  assert.equal((await (await db()).prepare("SELECT COUNT(*) AS n FROM hook_events WHERE hook_id=?").bind(slack.id).first<{ n: number }>())?.n, 1);
});

test("an address no computer asked about for a month is dropped; one in use stays", async () => {
  const old = await make(), used = await make(), database = await db();
  await database.prepare("UPDATE hooks SET collected_on='2020-01-01' WHERE id IN (?,?)").bind(old.id, used.id).run();
  await collect([used.id]); await cleanHookEvents({ DB: database } as any);
  assert.deepEqual((await collect([old.id, used.id])).missing, [old.id]);
});

test("size, waiting events, daily calls and addresses are bounded, and old events are cleaned", async () => {
  const hook = await make(undefined, bob), database = await db();
  assert.equal((await send(hook.path, "x".repeat(256 * 1024 + 1))).status, 413);
  assert.equal((await send(hook.path, new Uint8Array([0xff, 0xfe, 0x22]))).status, 400);
  const row = (n: number, bytes = 1, at = new Date().toISOString()) => database.prepare("INSERT INTO hook_events(id,hook_id,headers,body,bytes,received_at) VALUES (?,?,'{}','{}',?,?)").bind(`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, hook.id, bytes, at);
  await database.batch(Array.from({ length: MAX_WAITING_EVENTS }, (_, n) => row(n)));
  assert.equal((await send(hook.path, "{}")).status, 429);
  await database.prepare("DELETE FROM hook_events WHERE hook_id=?").bind(hook.id).run();
  await row(1, 5 * 1024 * 1024).run(); assert.equal((await send(hook.path, "{}")).status, 429, "and so is what they weigh together");
  await database.prepare("UPDATE hook_events SET bytes=1, received_at=? WHERE hook_id=?").bind("2020-01-01T00:00:00.000Z", hook.id).run();
  await cleanHookEvents({ DB: database } as any); assert.deepEqual((await collect([hook.id], bob)).events, []);
  await database.prepare("UPDATE hooks SET day=?, day_count=? WHERE id=?").bind(new Date().toISOString().slice(0, 10), MAX_EVENTS_PER_DAY, hook.id).run();
  assert.equal((await send(hook.path, "{}")).status, 429);
  await database.prepare("UPDATE hooks SET day='2020-01-01' WHERE id=?").bind(hook.id).run(); assert.equal((await send(hook.path, "{}")).status, 202, "the next day starts again");
  for (let n = 1; n < 20; n += 1) await make(undefined, bob);
  assert.equal((await call(`/v1/hooks/${randomBytes(16).toString("hex")}`, "PUT", { secretHash: "b".repeat(64), kind: "webhook" }, bob)).status, 409);
});
