// Public webhook addresses (Squad ADR-0349). A webhook automation runs on the
// person's own computer, which the internet cannot reach. This keeps what a
// service sends until that computer collects it, then deletes it. Signing
// secrets never come here: the computer checks GitHub's and Slack's
// signatures, so the headers and the body are passed on exactly as received.
import { z } from "zod";
import type { Env } from "./env.js";
import type { Principal } from "./auth.js";
import { ApiError, body, digest, equalSecret, ok, requireValue } from "./http.js";

export const MAX_HOOKS = 20;
export const MAX_EVENT_BYTES = 256 * 1024;
export const MAX_WAITING_EVENTS = 50;
export const MAX_WAITING_BYTES = 5 * 1024 * 1024;
export const MAX_EVENTS_PER_DAY = 1000;
export const EVENT_DAYS = 7;
export const UNUSED_DAYS = 30;
const HEADERS = ["content-type", "x-github-event", "x-github-delivery", "x-hub-signature-256", "x-slack-signature", "x-slack-request-timestamp"];
const CALL = /^\/v1\/hooks\/([a-f0-9]{32})\/([A-Za-z0-9_-]{43})$/;
const ONE = /^\/v1\/hooks\/([a-f0-9]{32})$/;
const DONE = /^\/v1\/hooks\/events\/([a-f0-9-]{36})$/;
type Bindings = Pick<Env, "DB">;

const today = () => new Date().toISOString().slice(0, 10);

async function rawBody(request: Request): Promise<{ text: string; bytes: number }> {
  requireValue(Number(request.headers.get("content-length") || 0) <= MAX_EVENT_BYTES, 413, "body_too_large", "The body is larger than 256 KB.");
  const chunks: Uint8Array[] = []; let size = 0;
  const reader = request.body?.getReader();
  while (reader) {
    const next = await reader.read(); if (next.done) break;
    size += next.value.byteLength;
    if (size > MAX_EVENT_BYTES) { await reader.cancel(); throw new ApiError(413, "body_too_large", "The body is larger than 256 KB."); }
    chunks.push(next.value);
  }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  // The signature covers these exact bytes, so nothing may be repaired here.
  try { return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes), bytes: size }; }
  catch { throw new ApiError(400, "invalid_body", "The body is not UTF-8 text."); }
}

const parsed = (text: string): Record<string, unknown> => { try { const value = JSON.parse(text); return value && typeof value === "object" ? value : {}; } catch { return {}; } };

/** A service calling an address. The secret in the path is the only credential, so every miss answers alike. */
export async function publicHookRoutes(request: Request, env: Bindings, url: URL): Promise<Response | null> {
  const call = url.pathname.match(CALL);
  if (!call || request.method !== "POST") return null;
  const hook = await env.DB.prepare("SELECT id,user_id,secret_hash,kind FROM hooks WHERE id=?").bind(call[1]).first<{ id: string; user_id: string; secret_hash: string; kind: string }>();
  const matches = await equalSecret(await digest(call[2]), hook?.secret_hash || "0".repeat(64));
  requireValue(hook && matches, 404, "hook_not_found", "Not found.");
  const { text, bytes } = await rawBody(request);
  const value = hook.kind === "slack" ? parsed(text) : {};
  // Slack asks a new address to repeat a word before it saves it. Repeating it
  // gives nothing away, and the computer may be asleep.
  if (value.type === "url_verification" && typeof value.challenge === "string") return new Response(value.challenge.slice(0, 500), { headers: { "content-type": "text/plain; charset=utf-8" } });
  const waiting = await env.DB.prepare("SELECT COUNT(*) AS n FROM hook_events WHERE hook_id=?").bind(hook.id).first<{ n: number }>();
  const held = await env.DB.prepare("SELECT COALESCE(SUM(e.bytes),0) AS n FROM hook_events e JOIN hooks h ON h.id=e.hook_id WHERE h.user_id=?").bind(hook.user_id).first<{ n: number }>();
  requireValue((waiting?.n || 0) < MAX_WAITING_EVENTS && (held?.n || 0) + bytes <= MAX_WAITING_BYTES, 429, "hook_full", "Too many events are waiting for this computer.");
  const day = today();
  const counted = await env.DB.prepare("UPDATE hooks SET day_count=CASE WHEN day=?1 THEN day_count+1 ELSE 1 END, day=?1 WHERE id=?2 AND (day<>?1 OR day_count<?3)").bind(day, hook.id, MAX_EVENTS_PER_DAY).run();
  requireValue(counted.meta.changes, 429, "hook_daily_limit", "This address reached its limit for today.");
  const headers = Object.fromEntries(HEADERS.flatMap(name => { const found = request.headers.get(name); return found ? [[name, found.slice(0, 300)]] : []; }));
  // A service that retries while the first copy waits must not start two runs.
  const key = headers["x-github-delivery"] || (typeof value.event_id === "string" ? value.event_id.slice(0, 200) : null);
  await env.DB.prepare("INSERT INTO hook_events(id,hook_id,event_key,headers,body,bytes,received_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(hook_id,event_key) DO NOTHING")
    .bind(crypto.randomUUID(), hook.id, key, JSON.stringify(headers), text, bytes, new Date().toISOString()).run();
  return ok({ accepted: true }, 202);
}

export async function hookRoutes(request: Request, env: Bindings, user: Pick<Principal, "id">, url: URL): Promise<Response | null> {
  if (!url.pathname.startsWith("/v1/hooks")) return null;
  const one = url.pathname.match(ONE);
  if (one && request.method === "PUT") {
    const input = await body(request, z.object({ secretHash: z.string().regex(/^[a-f0-9]{64}$/), kind: z.enum(["webhook", "github", "slack"]) }).strict(), 4096);
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM hooks WHERE user_id=? AND id<>?").bind(user.id, one[1]).first<{ n: number }>();
    requireValue((count?.n || 0) < MAX_HOOKS, 409, "hook_limit", `An account can have at most ${MAX_HOOKS} public webhook addresses.`);
    // A new secret drops what the old address received and nobody collected.
    const [, saved] = await env.DB.batch([
      env.DB.prepare("DELETE FROM hook_events WHERE hook_id IN (SELECT id FROM hooks WHERE id=? AND user_id=? AND secret_hash<>?)").bind(one[1], user.id, input.secretHash),
      env.DB.prepare("INSERT INTO hooks(id,user_id,secret_hash,kind,collected_on,created_at) VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET secret_hash=excluded.secret_hash, kind=excluded.kind, collected_on=excluded.collected_on WHERE hooks.user_id=excluded.user_id")
        .bind(one[1], user.id, input.secretHash, input.kind, today(), new Date().toISOString()),
    ]);
    requireValue(saved.meta.changes, 409, "hook_taken", "That address belongs to another account.");
    return ok({ id: one[1] });
  }
  if (one && request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM hooks WHERE id=? AND user_id=?").bind(one[1], user.id).run();
    return ok({ removed: one[1] });
  }
  // A computer asks only for the addresses its own automations hold, so two
  // computers on one account never take each other's events.
  if (url.pathname === "/v1/hooks/collect" && request.method === "POST") {
    const { ids } = await body(request, z.object({ ids: z.array(z.string().regex(/^[a-f0-9]{32}$/)).max(MAX_HOOKS) }).strict(), 4096);
    if (!ids.length) return ok({ events: [], missing: [] });
    const marks = ids.map(() => "?").join(",");
    const held = (await env.DB.prepare(`SELECT id,collected_on FROM hooks WHERE user_id=? AND id IN (${marks})`).bind(user.id, ...ids).all<{ id: string; collected_on: string }>()).results;
    const known = new Set(held.map(row => row.id));
    // Written once a day, not at every collection.
    const stale = held.filter(row => row.collected_on !== today());
    if (stale.length) await env.DB.batch(stale.map(row => env.DB.prepare("UPDATE hooks SET collected_on=? WHERE id=?").bind(today(), row.id)));
    const rows = (await env.DB.prepare(`SELECT e.id,e.hook_id,e.headers,e.body,e.received_at FROM hook_events e JOIN hooks h ON h.id=e.hook_id WHERE h.user_id=? AND e.hook_id IN (${marks})
      AND e.id IN (SELECT n.id FROM hook_events n WHERE n.hook_id=e.hook_id ORDER BY n.received_at,n.id LIMIT 1) ORDER BY e.received_at`).bind(user.id, ...ids).all<Record<string, string>>()).results;
    return ok({ events: rows.map(row => ({ id: row.id, hookId: row.hook_id, headers: JSON.parse(row.headers), body: row.body, receivedAt: row.received_at })), missing: ids.filter(id => !known.has(id)) });
  }
  const done = url.pathname.match(DONE);
  if (done && request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM hook_events WHERE id=? AND hook_id IN (SELECT id FROM hooks WHERE user_id=?)").bind(done[1], user.id).run();
    return ok({ id: done[1] });
  }
  throw new ApiError(404, "route_not_found", "Squad API route not found.");
}

/**
 * Events no computer collected in a week are removed, and so is an address no
 * computer asked about in a month. A computer that comes back later learns the
 * address is missing and registers the same one again.
 */
export async function cleanHookEvents(env: Bindings): Promise<void> {
  const before = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM hook_events WHERE received_at<?").bind(before(EVENT_DAYS)),
    env.DB.prepare("DELETE FROM hook_events WHERE hook_id IN (SELECT id FROM hooks WHERE collected_on<?)").bind(before(UNUSED_DAYS).slice(0, 10)),
    env.DB.prepare("DELETE FROM hooks WHERE collected_on<?").bind(before(UNUSED_DAYS).slice(0, 10)),
  ]);
}
