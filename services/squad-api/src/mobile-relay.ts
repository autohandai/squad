import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import type { Env } from "./env.js";
import type { Principal } from "./auth.js";
import { ApiError, body, digest, ok, requireValue, token } from "./http.js";
import { accessOwner } from "./owners.js";
import { verifyIdentity } from "./auth.js";
import { PushUnavailable, pushRequestSchema, pushTokenSchema, sendToApple, type ApnsEnvironment } from "./push.js";
import { activityPurpose, activityPushSchema, activityTokenSchema, sendActivityToApple } from "./activity-push.js";

const registrationSchema = z.object({
  computerID: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/), actorID: z.string().min(1).max(256),
  ownerScope: z.string().regex(/^[a-f0-9]{64}$/), teamID: z.string().min(1).max(256).optional(),
}).strict();
type RelayScope = { roomID: string; principalID: string; ownerKey: string; computerID: string; teamID: string | null };
const identifier = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const packetSchema = z.object({ version: z.literal(1), kind: z.enum(["pair", "device"]), computerID: identifier, peerID: identifier, requestID: identifier, sealed: z.string().min(40).max(2_800_000) }).strict();
type Packet = z.infer<typeof packetSchema>;
type ForwardResult = { status: number; packet?: Packet };
type ControlResult<T> = { success: true; data: T } | { success: false; status: number; code: string; message: string };
const failure = (status: number, code: string, message: string): ControlResult<never> => ({ success: false, status, code, message });
function accepted<T>(result: ControlResult<T>): T {
  if (!result.success) throw new ApiError(result.status, result.code, result.message);
  return result.data;
}
type CapabilityRow = { hash: string; pairing_id: string; device_id: string | null; expires_at: number };
interface Pending { host: WebSocket; packet: Packet; resolve: (result: ForwardResult) => void; timer: ReturnType<typeof setTimeout> }
const hostAttachment = z.object({ leaseUntil: z.number(), connectedAt: z.number(), mailbox: z.boolean().optional() });
/**
 * The mailbox (ADR-0300): sealed messages a phone leaves for a computer that
 * is away. The relay can't read them; it keeps them per approved device, for a
 * day at most, and deletes each when the computer acknowledges it. Exactly
 * once comes from the computer's receipts, not from here.
 */
export const MAILBOX = Object.freeze({ ttlMs: 24 * 3600_000, maxBytes: 64 * 1024, perDevice: 100, perRoomBytes: 2 * 1024 * 1024, perMinute: 120 });
type MailRow = { id: number; device_id: string; request_id: string; packet: string; size: number; created_at: number };

/** One actor/owner/dataset/computer route. Encryption keys stay on the devices. */
export class MobileRelay extends DurableObject<Env> {
  private pending = new Map<string, Pending>();
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS scope (id INTEGER PRIMARY KEY CHECK(id=1), roomID TEXT NOT NULL, principalID TEXT NOT NULL, ownerKey TEXT NOT NULL, computerID TEXT NOT NULL, teamID TEXT)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS capabilities (hash TEXT PRIMARY KEY, pairing_id TEXT NOT NULL UNIQUE, device_id TEXT, expires_at INTEGER NOT NULL)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS mail (id INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT NOT NULL, request_id TEXT NOT NULL, packet TEXT NOT NULL, size INTEGER NOT NULL, created_at INTEGER NOT NULL, UNIQUE(device_id, request_id))");
    // When this computer last asked to notify each phone (ADR-0324).
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS pushes (device_id TEXT NOT NULL, at INTEGER NOT NULL)");
  }
  /** A phone this computer approved: it holds a route here (QR claim or grant). */
  paired(deviceID: string): boolean {
    return this.ctx.storage.sql.exec<{ total: number }>("SELECT COUNT(*) AS total FROM capabilities WHERE device_id=?", deviceID).one().total > 0;
  }
  /**
   * Whether one more notification to this phone is allowed now: only to a
   * paired phone, at most 10 a minute and 120 an hour each. A burst of
   * permission questions (a demo build asked 17, ADR-0161) still arrives;
   * a computer in a loop cannot flood the phone.
   */
  allowPush(deviceID: string, now = Date.now()): ControlResult<{ allowed: true }> {
    if (!this.paired(deviceID)) return failure(404, "device_not_paired", "This phone is not paired with this computer.");
    this.ctx.storage.sql.exec("DELETE FROM pushes WHERE at<?", now - 3600_000);
    const recent = this.ctx.storage.sql.exec<{ minute: number; hour: number }>("SELECT SUM(CASE WHEN at>=? THEN 1 ELSE 0 END) AS minute, COUNT(*) AS hour FROM pushes WHERE device_id=?", now - 60_000, deviceID).one();
    if ((recent.minute || 0) >= 10 || (recent.hour || 0) >= 120) return failure(429, "push_rate_limited", "Too many notifications to this phone. Try again later.");
    this.ctx.storage.sql.exec("INSERT INTO pushes(device_id,at) VALUES (?,?)", deviceID, now);
    return { success: true, data: { allowed: true } };
  }
  /**
   * Live Activity updates (ADR-0329) have their own allowance, so a long
   * task's progress never uses up the notifications a permission question
   * needs: 20 a minute and 300 an hour per phone. The computer already sends
   * at most one progress update every 15 seconds per activity.
   */
  allowActivityPush(deviceID: string, now = Date.now()): ControlResult<{ allowed: true }> {
    if (!this.paired(deviceID)) return failure(404, "device_not_paired", "This phone is not paired with this computer.");
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS activity_pushes (device_id TEXT NOT NULL, at INTEGER NOT NULL)");
    this.ctx.storage.sql.exec("DELETE FROM activity_pushes WHERE at<?", now - 3600_000);
    const recent = this.ctx.storage.sql.exec<{ minute: number; hour: number }>("SELECT SUM(CASE WHEN at>=? THEN 1 ELSE 0 END) AS minute, COUNT(*) AS hour FROM activity_pushes WHERE device_id=?", now - 60_000, deviceID).one();
    if ((recent.minute || 0) >= 20 || (recent.hour || 0) >= 300) return failure(429, "push_rate_limited", "Too many Live Activity updates to this phone. Try again later.");
    this.ctx.storage.sql.exec("INSERT INTO activity_pushes(device_id,at) VALUES (?,?)", deviceID, now);
    return { success: true, data: { allowed: true } };
  }
  /** Recent mail requests per device, for the rate limit. Lost on eviction, which only resets it. */
  private mailRate = new Map<string, number[]>();
  /** The approved device a grant belongs to; never a pairing capability. */
  private device(hash: string): string | null {
    const row = this.ctx.storage.sql.exec<CapabilityRow>("SELECT * FROM capabilities WHERE hash=?", hash).toArray()[0];
    return row?.device_id ?? null;
  }
  /** How long mail is kept: a day, or less where set (tests); never more. */
  private get mailTtl(): number { return Math.min(MAILBOX.ttlMs, Math.max(1000, Number(this.env.SQUAD_MAILBOX_TTL_MS) || MAILBOX.ttlMs)); }
  /** What this room holds, for tests; changes nothing. */
  mailCount(): number { return this.ctx.storage.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM mail").one().count; }
  private dropExpiredMail(): void {
    if (this.env.SQUAD_MAILBOX === "off") this.ctx.storage.sql.exec("DELETE FROM mail");
    else this.ctx.storage.sql.exec("DELETE FROM mail WHERE created_at<?", Date.now() - this.mailTtl);
  }
  leaveMail(hash: string, packet: Packet): ControlResult<{ waiting: number }> {
    const scope = this.ctx.storage.sql.exec<{ computerID: string }>("SELECT computerID FROM scope WHERE id=1").toArray()[0];
    const device = this.device(hash);
    if (!device || packet.kind !== "device" || packet.peerID !== device || scope?.computerID !== packet.computerID) return failure(403, "relay_unavailable", "The encrypted request could not be accepted.");
    const now = Date.now(), recent = (this.mailRate.get(device) || []).filter(at => at > now - 60_000);
    if (recent.length >= MAILBOX.perMinute) return failure(429, "mailbox_busy", "Too many messages at once. Try again in a minute.");
    this.mailRate.set(device, [...recent, now]);
    this.dropExpiredMail();
    const text = JSON.stringify(packet), size = new TextEncoder().encode(text).byteLength;
    const known = this.ctx.storage.sql.exec("SELECT id FROM mail WHERE device_id=? AND request_id=?", device, packet.requestID).toArray()[0];
    if (!known) {
      const { count } = this.ctx.storage.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM mail WHERE device_id=?", device).one();
      const room = this.ctx.storage.sql.exec<{ bytes: number | null }>("SELECT SUM(size) AS bytes FROM mail").one().bytes || 0;
      if (count >= MAILBOX.perDevice || room + size > MAILBOX.perRoomBytes) return failure(429, "mailbox_full", "The relay is holding as much as it can for this computer.");
      this.ctx.storage.sql.exec("INSERT INTO mail(device_id,request_id,packet,size,created_at) VALUES (?,?,?,?,?)", device, packet.requestID, text, size, now);
      // The earliest expiry wins; the alarm sets the next one.
      void this.ctx.storage.getAlarm().then(at => { if (at === null || at > now + this.mailTtl) return this.ctx.storage.setAlarm(now + this.mailTtl); });
      this.deliverMail();
    }
    return { success: true, data: { waiting: this.waitingMail(device) } };
  }
  private waitingMail(device: string): number {
    return this.ctx.storage.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM mail WHERE device_id=? AND created_at>=?", device, Date.now() - this.mailTtl).one().count;
  }
  mailStatus(hash: string): ControlResult<{ waiting: number }> {
    const device = this.device(hash);
    if (!device) return failure(403, "relay_unavailable", "The encrypted request could not be accepted.");
    return { success: true, data: { waiting: this.waitingMail(device) } };
  }
  takeBackMail(hash: string, requestID: string): ControlResult<{ removed: boolean }> {
    const device = this.device(hash);
    if (!device) return failure(403, "relay_unavailable", "The encrypted request could not be accepted.");
    const removed = this.ctx.storage.sql.exec("DELETE FROM mail WHERE device_id=? AND request_id=?", device, requestID).rowsWritten > 0;
    return { success: true, data: { removed } };
  }
  /** Hands every waiting message, oldest first, to a connected computer that reads mail. */
  private deliverMail(): void {
    const host = this.host();
    if (!host || !hostAttachment.parse(host.deserializeAttachment()).mailbox) return;
    this.dropExpiredMail();
    for (const row of this.ctx.storage.sql.exec<MailRow>("SELECT * FROM mail ORDER BY id").toArray()) {
      try { host.send(JSON.stringify({ type: "mail", id: row.id, packet: JSON.parse(row.packet) })); } catch { return; }
    }
  }
  async alarm(): Promise<void> {
    this.dropExpiredMail();
    const next = this.ctx.storage.sql.exec<{ oldest: number | null }>("SELECT MIN(created_at) AS oldest FROM mail").one().oldest;
    if (next) await this.ctx.storage.setAlarm(next + this.mailTtl);
  }
  configure(scope: RelayScope): ControlResult<{ roomID: string }> {
    const saved = this.ctx.storage.sql.exec<RelayScope>("SELECT roomID,principalID,ownerKey,computerID,teamID FROM scope WHERE id=1").toArray()[0];
    if (saved && (saved.roomID !== scope.roomID || saved.principalID !== scope.principalID || saved.ownerKey !== scope.ownerKey
      || saved.computerID !== scope.computerID || saved.teamID !== scope.teamID)) return failure(409, "relay_scope_changed", "This relay belongs to a different computer context.");
    if (!saved) this.ctx.storage.sql.exec("INSERT INTO scope(id,roomID,principalID,ownerKey,computerID,teamID) VALUES (1,?,?,?,?,?)", scope.roomID, scope.principalID, scope.ownerKey, scope.computerID, scope.teamID);
    return { success: true, data: { roomID: scope.roomID } };
  }
  saveOffer(pairingID: string, hash: string, expiresAt: number): ControlResult<{ saved: true }> {
    if (expiresAt <= Date.now() / 1000 || expiresAt > Date.now() / 1000 + 610) return failure(400, "offer_expired", "Generate a new pairing code.");
    this.ctx.storage.sql.exec("DELETE FROM capabilities WHERE device_id IS NULL");
    this.ctx.storage.sql.exec("INSERT INTO capabilities(hash,pairing_id,device_id,expires_at) VALUES (?,?,NULL,?)", hash, pairingID, expiresAt * 1000);
    return { success: true, data: { saved: true } };
  }
  approve(pairingID: string, deviceID: string): ControlResult<{ approved: true }> {
    const row = this.ctx.storage.sql.exec<CapabilityRow>("SELECT * FROM capabilities WHERE pairing_id=?", pairingID).toArray()[0];
    if (!row || row.expires_at <= Date.now()) return failure(400, "offer_expired", "Generate a new pairing code.");
    if (row.device_id && row.device_id !== deviceID) return failure(409, "claim_changed", "This pairing code already belongs to another phone.");
    if (!row.device_id && this.ctx.storage.sql.exec<{ total: number }>("SELECT COUNT(DISTINCT device_id) AS total FROM capabilities WHERE device_id IS NOT NULL AND device_id<>?", deviceID).one().total >= 20) return failure(409, "device_limit", "Disconnect a phone before pairing another one.");
    this.ctx.storage.sql.exec("UPDATE capabilities SET device_id=? WHERE pairing_id=?", deviceID, pairingID);
    return { success: true, data: { approved: true } };
  }
  /**
   * The computer gives an approved device a standing route (ADR-0228), e.g. a
   * phone first approved on the local network. Only the SHA-256 of the token
   * arrives here; the token itself travels to the phone inside the device's
   * own AES-GCM channel. One grant per device, replaced in place. A grant can
   * never route a pairing packet: its pairing_id is not a valid packet peer ID
   * and it has no pairing expiry.
   */
  grant(grants: { deviceID: string; hash: string }[]): ControlResult<{ granted: number }> {
    const devices = this.ctx.storage.sql.exec<{ device_id: string }>("SELECT DISTINCT device_id FROM capabilities WHERE device_id IS NOT NULL").toArray().map(row => row.device_id);
    if (new Set([...devices, ...grants.map(grant => grant.deviceID)]).size > 20) return failure(409, "device_limit", "Disconnect a phone before pairing another one.");
    for (const { deviceID, hash } of grants) {
      this.ctx.storage.sql.exec("DELETE FROM capabilities WHERE pairing_id=? OR hash=?", `grant:${deviceID}`, hash);
      this.ctx.storage.sql.exec("INSERT INTO capabilities(hash,pairing_id,device_id,expires_at) VALUES (?,?,?,0)", hash, `grant:${deviceID}`, deviceID);
    }
    return { success: true, data: { granted: grants.length } };
  }
  revoke(deviceID: string): { removed: true } {
    this.ctx.storage.sql.exec("DELETE FROM capabilities WHERE device_id=?", deviceID);
    this.ctx.storage.sql.exec("DELETE FROM pushes WHERE device_id=?", deviceID);
    this.ctx.storage.sql.exec("DELETE FROM mail WHERE device_id=?", deviceID);
    return { removed: true };
  }
  synchronize(deviceIDs: string[]): { synchronized: true } {
    if (!deviceIDs.length) { this.ctx.storage.sql.exec("DELETE FROM capabilities WHERE device_id IS NOT NULL"); this.ctx.storage.sql.exec("DELETE FROM mail"); }
    else {
      this.ctx.storage.sql.exec(`DELETE FROM capabilities WHERE device_id IS NOT NULL AND device_id NOT IN (${deviceIDs.map(() => "?").join(",")})`, ...deviceIDs);
      this.ctx.storage.sql.exec(`DELETE FROM mail WHERE device_id NOT IN (${deviceIDs.map(() => "?").join(",")})`, ...deviceIDs);
    }
    return { synchronized: true };
  }
  renew(): { renewed: boolean; leaseUntil: number } {
    const socket = this.ctx.getWebSockets("host").find(socket => socket.readyState === WebSocket.OPEN);
    if (!socket) return { renewed: false, leaseUntil: 0 };
    const current = hostAttachment.parse(socket.deserializeAttachment()), leaseUntil = Date.now() + 10 * 60_000;
    socket.serializeAttachment({ ...current, leaseUntil });
    return { renewed: true, leaseUntil };
  }
  private finish(id: string, result: ForwardResult): void {
    const pending = this.pending.get(id); if (!pending) return;
    this.pending.delete(id); clearTimeout(pending.timer); pending.resolve(result);
  }
  private host(): WebSocket | undefined {
    return this.ctx.getWebSockets("host").find(socket => {
      const attachment = hostAttachment.safeParse(socket.deserializeAttachment());
      return socket.readyState === WebSocket.OPEN && attachment.success && attachment.data.leaseUntil > Date.now();
    });
  }
  async forward(hash: string, packet: Packet): Promise<ForwardResult> {
    const row = this.ctx.storage.sql.exec<CapabilityRow>("SELECT * FROM capabilities WHERE hash=?", hash).toArray()[0];
    const scope = this.ctx.storage.sql.exec<{ computerID: string }>("SELECT computerID FROM scope WHERE id=1").toArray()[0];
    if (!row || !scope || scope.computerID !== packet.computerID) return { status: 403 };
    const authorized = packet.kind === "pair" ? row.pairing_id === packet.peerID && row.expires_at > Date.now() : row.device_id === packet.peerID;
    if (!authorized) return { status: 403 };
    const host = this.host(); if (!host) return { status: 503 };
    if (this.pending.size >= 16) return { status: 429 };
    const id = crypto.randomUUID(), { promise, resolve } = Promise.withResolvers<ForwardResult>();
    const timer = setTimeout(() => this.finish(id, { status: 504 }), 25_000);
    this.pending.set(id, { host, packet, timer, resolve });
    try { host.send(JSON.stringify({ type: "packet", id, packet })); }
    catch { this.finish(id, { status: 503 }); }
    return promise;
  }
  async fetch(request: Request): Promise<Response> {
    // Only the authenticated Worker control route can reach this upgrade.
    if (request.headers.get("upgrade") !== "websocket") return new Response("WebSocket required.", { status: 426 });
    for (const socket of this.ctx.getWebSockets("host")) {
      for (const [id, pending] of this.pending) if (pending.host === socket) this.finish(id, { status: 503 });
      socket.close(1000, "Computer reconnected.");
    }
    const pair = new WebSocketPair(), client = pair[0], server = pair[1];
    this.ctx.acceptWebSocket(server, ["host"]);
    const leaseUntil = Date.now() + 10 * 60_000;
    // Only a computer that says it reads mail is sent any (an older one would close on it).
    server.serializeAttachment({ leaseUntil, connectedAt: Date.now(), mailbox: request.headers.get("x-squad-mailbox") === "1" });
    const scope = this.ctx.storage.sql.exec<{ computerID: string }>("SELECT computerID FROM scope WHERE id=1").one();
    server.send(JSON.stringify({ type: "relay.ready", protocolVersion: 1, computerID: scope.computerID, leaseUntil }));
    this.dropExpiredMail();
    this.deliverMail();
    return new Response(null, { status: 101, webSocket: client });
  }
  webSocketMessage(socket: WebSocket, input: string | ArrayBuffer): void {
    try {
      if (typeof input !== "string" || new TextEncoder().encode(input).byteLength > 3 * 1024 * 1024) { socket.close(1009, "Invalid relay response."); return; }
      const message = z.discriminatedUnion("type", [
        z.object({ type: z.literal("packet.reply"), id: z.uuid(), packet: packetSchema }).strict(),
        z.object({ type: z.literal("packet.error"), id: z.uuid(), status: z.union([z.literal(400), z.literal(401), z.literal(403), z.literal(409), z.literal(429), z.literal(503)]) }).strict(),
        z.object({ type: z.literal("mail.ack"), id: z.number().int().positive() }).strict(),
      ]).parse(JSON.parse(input));
      if (message.type === "mail.ack") { this.ctx.storage.sql.exec("DELETE FROM mail WHERE id=?", message.id); return; }
      const pending = this.pending.get(message.id);
      if (!pending || pending.host !== socket) return;
      if (message.type === "packet.error") { this.finish(message.id, { status: message.status }); return; }
      if (message.packet.computerID !== pending.packet.computerID || message.packet.peerID !== pending.packet.peerID
        || message.packet.requestID !== pending.packet.requestID || message.packet.kind !== pending.packet.kind) { this.finish(message.id, { status: 502 }); return; }
      this.finish(message.id, { status: 200, packet: message.packet });
    } catch { socket.close(1008, "Invalid relay response."); }
  }
  webSocketClose(socket: WebSocket): void {
    for (const [id, pending] of this.pending) if (pending.host === socket) this.finish(id, { status: 503 });
  }
  webSocketError(socket: WebSocket): void { this.webSocketClose(socket); }
}

export async function publicMobileRelay(request: Request, env: Env, url: URL, ctx: ExecutionContext): Promise<Response | null> {
  const mailbox = url.pathname.match(/^\/mobile\/([a-f0-9]{64})\/v1\/mailbox(?:\/(status)|\/([A-Za-z0-9_-]{1,100}))?$/);
  if (mailbox) return phoneMailbox(request, env, ctx, mailbox[1], mailbox[2], mailbox[3]);
  const match = url.pathname.match(/^\/mobile\/([a-f0-9]{64})\/v1\/mobile$/);
  if (!match || request.method !== "POST") return null;
  requireValue(!request.headers.has("origin"), 403, "native_required", "Use the native phone connection.");
  const input = await body(request, z.object({ relayToken: z.string().regex(/^[a-f0-9]{64}$/), packet: packetSchema }).strict());
  // An untrusted URL cannot allocate a persistent object for a guessed route.
  const registered = await env.DB.prepare("SELECT id FROM mobile_relay_routes WHERE id=?").bind(match[1]).first();
  requireValue(registered, 403, "relay_unavailable", "The encrypted request could not be accepted.");
  const result = await ctx.exports.MobileRelay.getByName(match[1]).forward(await digest(input.relayToken), input.packet);
  return Response.json(result.packet || { error: "The computer could not accept this request. Reconnect and try again." }, { status: result.status, headers: { "cache-control": "no-store" } });
}

/** Leave (POST), count (POST …/status) or take back (DELETE …/<requestID>) sealed mail (ADR-0300). */
async function phoneMailbox(request: Request, env: Env, ctx: ExecutionContext, roomID: string, status?: string, requestID?: string): Promise<Response | null> {
  if (request.method !== (requestID ? "DELETE" : "POST")) return null;
  // Off: answer as a relay without a mailbox, so phones keep their messages.
  // Each room deletes what it holds when its computer next connects or its
  // alarm fires (`deliverMail`, `alarm`).
  requireValue(env.SQUAD_MAILBOX !== "off", 404, "route_not_found", "Squad API route not found.");
  requireValue(!request.headers.has("origin"), 403, "native_required", "Use the native phone connection.");
  const registered = await env.DB.prepare("SELECT id FROM mobile_relay_routes WHERE id=?").bind(roomID).first();
  requireValue(registered, 403, "relay_unavailable", "The encrypted request could not be accepted.");
  const room = ctx.exports.MobileRelay.getByName(roomID);
  if (status || requestID) {
    const input = await body(request, z.object({ relayToken: z.string().regex(/^[a-f0-9]{64}$/) }).strict());
    return ok(accepted(status ? await room.mailStatus(await digest(input.relayToken)) : await room.takeBackMail(await digest(input.relayToken), requestID!)));
  }
  const input = await body(request, z.object({ relayToken: z.string().regex(/^[a-f0-9]{64}$/), packet: packetSchema }).strict(), MAILBOX.maxBytes);
  return ok(accepted(await room.leaveMail(await digest(input.relayToken), input.packet)), 202);
}

interface RouteRow { id: string; principal_id: string; owner_key: string; computer_id: string; team_id: string | null }
async function currentIdentity(request: Request, env: Env, user: Principal): Promise<void> {
  const identity = request.headers.get("x-autohand-identity");
  requireValue(identity, 401, "identity_required", "Present the computer's current Autohand credential.");
  const profile = await verifyIdentity(identity, env);
  requireValue(profile.id === user.subject && user.issuer === new URL(env.IDENTITY_ORIGIN).origin, 401, "identity_mismatch", "The account on this computer changed.");
}

export async function mobileRelayRoutes(request: Request, env: Env, user: Principal, url: URL, ctx: ExecutionContext): Promise<Response | null> {
  if (url.pathname !== "/v1/mobile-relays" && !url.pathname.startsWith("/v1/mobile-relays/")) return null;
  await currentIdentity(request, env, user);
  if (url.pathname === "/v1/mobile-relays" && request.method === "POST") {
    const input = await body(request, registrationSchema);
    requireValue(input.actorID === user.subject, 403, "relay_actor_mismatch", "The computer must use its current signed-in account.");
    const access = await accessOwner(request, env, user, input.teamID, true);
    const roomID = await digest(JSON.stringify([user.id, access.key, input.ownerScope, input.computerID]));
    const room = ctx.exports.MobileRelay.getByName(roomID);
    accepted(await room.configure({ roomID, principalID: user.id, ownerKey: access.key, computerID: input.computerID, teamID: input.teamID || null }));
    await env.DB.prepare(`INSERT INTO mobile_relay_routes(id,principal_id,owner_key,computer_id,team_id,last_seen_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET last_seen_at=excluded.last_seen_at`).bind(roomID, user.id, access.key, input.computerID, input.teamID || null, new Date().toISOString()).run();
    return ok({ roomID }, 201);
  }
  // Every computer this account has connected through the relay, newest
  // first (ADR-0282). Names and last-connected times only: no routes, rooms
  // or device ids leave this list.
  if (url.pathname === "/v1/mobile-relays" && request.method === "GET") {
    const rows = (await env.DB.prepare("SELECT computer_id,computer_name,team_id,last_seen_at FROM mobile_relay_routes WHERE principal_id=? ORDER BY last_seen_at DESC LIMIT 50")
      .bind(user.id).all<{ computer_id: string; computer_name: string; team_id: string | null; last_seen_at: string }>()).results;
    return ok({ computers: rows.map(row => ({ computerID: row.computer_id, name: row.computer_name || "", team: Boolean(row.team_id), lastSeenAt: row.last_seen_at })) });
  }
  const match = url.pathname.match(/^\/v1\/mobile-relays\/([a-f0-9]{64})(.*)$/); if (!match) return null;
  const row = await env.DB.prepare("SELECT * FROM mobile_relay_routes WHERE id=? AND principal_id=?").bind(match[1], user.id).first<RouteRow>();
  requireValue(row, 404, "relay_not_found", "Computer relay not found.");
  const access = await accessOwner(request, env, user, row.team_id || undefined, true);
  requireValue(access.key === row.owner_key, 404, "relay_not_found", "Computer relay not found.");
  const room = ctx.exports.MobileRelay.getByName(row.id), path = match[2];
  if (path === "/host" && request.method === "GET") return room.fetch(new Request("https://relay.internal/host", { headers: { upgrade: request.headers.get("upgrade") || "", "x-squad-mailbox": request.headers.get("x-squad-mailbox") === "1" ? "1" : "0" } }));
  if (path === "/lease" && request.method === "POST") return ok(await room.renew());
  if (path === "/name" && request.method === "PUT") {
    const input = await body(request, z.object({ computerName: z.string().trim().min(1).max(120) }).strict());
    await env.DB.prepare("UPDATE mobile_relay_routes SET computer_name=? WHERE id=? AND principal_id=?").bind(input.computerName, row.id, user.id).run();
    return ok({ computerName: input.computerName });
  }
  if (path === "/devices/sync" && request.method === "POST") {
    const input = await body(request, z.object({ deviceIDs: z.array(z.uuid()).max(20) }).strict());
    // Tokens of phones this computer no longer has go with their routes.
    if (!input.deviceIDs.length) await env.DB.prepare("DELETE FROM mobile_push_tokens WHERE route_id=?").bind(row.id).run();
    else await env.DB.prepare(`DELETE FROM mobile_push_tokens WHERE route_id=? AND device_id NOT IN (${input.deviceIDs.map(() => "?").join(",")})`).bind(row.id, ...input.deviceIDs).run();
    if (!input.deviceIDs.length) await env.DB.prepare("DELETE FROM mobile_activity_tokens WHERE route_id=?").bind(row.id).run();
    else await env.DB.prepare(`DELETE FROM mobile_activity_tokens WHERE route_id=? AND device_id NOT IN (${input.deviceIDs.map(() => "?").join(",")})`).bind(row.id, ...input.deviceIDs).run();
    return ok(await room.synchronize(input.deviceIDs));
  }
  // Notifications (ADR-0324): the computer registers the token its phone
  // sent over their encrypted channel, then asks for a push when a member
  // needs the person and the phone is not connected.
  const pushToken = path.match(/^\/devices\/([a-f0-9-]{36})\/push-token$/);
  if (pushToken && request.method === "PUT") {
    const deviceID = z.uuid().parse(pushToken[1]), input = await body(request, pushTokenSchema);
    requireValue(await room.paired(deviceID), 404, "device_not_paired", "This phone is not paired with this computer.");
    const now = new Date().toISOString();
    await env.DB.batch([
      // A reinstalled or re-paired phone keeps its token under a new device id.
      env.DB.prepare("DELETE FROM mobile_push_tokens WHERE route_id=? AND token=? AND device_id<>?").bind(row.id, input.token, deviceID),
      env.DB.prepare(`INSERT INTO mobile_push_tokens(route_id,device_id,token,environment,updated_at) VALUES (?,?,?,?,?)
        ON CONFLICT(route_id,device_id) DO UPDATE SET token=excluded.token,environment=excluded.environment,updated_at=excluded.updated_at`).bind(row.id, deviceID, input.token, input.environment, now),
    ]);
    return ok({ registered: true, environment: input.environment, updatedAt: now });
  }
  if (pushToken && request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM mobile_push_tokens WHERE route_id=? AND device_id=?").bind(row.id, pushToken[1]).run();
    return ok({ registered: false });
  }
  const push = path.match(/^\/devices\/([a-f0-9-]{36})\/push$/);
  if (push && request.method === "POST") {
    const deviceID = z.uuid().parse(push[1]), input = await body(request, pushRequestSchema, 8 * 1024);
    const target = await env.DB.prepare("SELECT token,environment FROM mobile_push_tokens WHERE route_id=? AND device_id=?").bind(row.id, deviceID)
      .first<{ token: string; environment: ApnsEnvironment }>();
    requireValue(target, 404, "push_not_registered", "This phone has not turned on notifications for this computer.");
    accepted(await room.allowPush(deviceID));
    let result;
    try { result = await sendToApple(env, target, input, row.computer_id); }
    catch (failure) {
      if (failure instanceof PushUnavailable) throw new ApiError(503, "push_unavailable", "Notifications are not set up on this relay.");
      throw new ApiError(502, "push_failed", "Apple did not take the notification. Try again.");
    }
    if (result.gone) {
      await env.DB.prepare("DELETE FROM mobile_push_tokens WHERE route_id=? AND device_id=? AND token=?").bind(row.id, deviceID, target.token).run();
      throw new ApiError(410, "push_token_gone", "This phone no longer accepts notifications. It registers again when Squad opens.");
    }
    requireValue(result.status >= 200 && result.status < 300, result.status === 429 ? 429 : 502, "push_failed", "Apple did not take the notification. Try again.");
    await env.DB.prepare("UPDATE mobile_push_tokens SET last_sent_at=? WHERE route_id=? AND device_id=?").bind(new Date().toISOString(), row.id, deviceID).run();
    return ok({ sent: true, apnsID: result.apnsID });
  }
  // Live Activities (ADR-0329): the computer hands over the tokens its phone
  // sent it, then asks for an update while the phone is not connected.
  const activityToken = path.match(/^\/devices\/([a-f0-9-]{36})\/activity-token$/);
  if (activityToken && request.method === "PUT") {
    const deviceID = z.uuid().parse(activityToken[1]), input = await body(request, activityTokenSchema);
    requireValue(await room.paired(deviceID), 404, "device_not_paired", "This phone is not paired with this computer.");
    if (!input.token) {
      await env.DB.prepare("DELETE FROM mobile_activity_tokens WHERE route_id=? AND device_id=? AND purpose=?").bind(row.id, deviceID, input.purpose).run();
      return ok({ registered: false });
    }
    const now = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO mobile_activity_tokens(route_id,device_id,purpose,token,environment,updated_at) VALUES (?,?,?,?,?,?)
        ON CONFLICT(route_id,device_id,purpose) DO UPDATE SET token=excluded.token,environment=excluded.environment,updated_at=excluded.updated_at`).bind(row.id, deviceID, input.purpose, input.token, input.environment, now),
      // An activity that ended without a word leaves its token behind: keep the newest eight per phone.
      env.DB.prepare(`DELETE FROM mobile_activity_tokens WHERE route_id=? AND device_id=? AND purpose LIKE 'activity:%' AND purpose NOT IN
        (SELECT purpose FROM mobile_activity_tokens WHERE route_id=? AND device_id=? AND purpose LIKE 'activity:%' ORDER BY updated_at DESC LIMIT 8)`).bind(row.id, deviceID, row.id, deviceID),
    ]);
    return ok({ registered: true, purpose: input.purpose, updatedAt: now });
  }
  const activity = path.match(/^\/devices\/([a-f0-9-]{36})\/activity$/);
  if (activity && request.method === "POST") {
    const deviceID = z.uuid().parse(activity[1]), input = await body(request, activityPushSchema, 4 * 1024), wanted = activityPurpose(input);
    const target = await env.DB.prepare("SELECT token,environment FROM mobile_activity_tokens WHERE route_id=? AND device_id=? AND purpose=?").bind(row.id, deviceID, wanted)
      .first<{ token: string; environment: ApnsEnvironment }>();
    requireValue(target, 404, "push_not_registered", "This phone has no Live Activity to update for this computer.");
    accepted(await room.allowActivityPush(deviceID));
    let result;
    try { result = await sendActivityToApple(env, target, input); }
    catch (failure) {
      if (failure instanceof PushUnavailable) throw new ApiError(503, "push_unavailable", "Notifications are not set up on this relay.");
      throw new ApiError(502, "push_failed", "Apple did not take the update. Try again.");
    }
    const forget = () => env.DB.prepare("DELETE FROM mobile_activity_tokens WHERE route_id=? AND device_id=? AND purpose=? AND token=?").bind(row.id, deviceID, wanted, target.token).run();
    if (result.gone) { await forget(); throw new ApiError(410, "push_token_gone", "This Live Activity is no longer on the phone."); }
    requireValue(result.status >= 200 && result.status < 300, result.status === 429 ? 429 : 502, "push_failed", "Apple did not take the update. Try again.");
    // An ended activity's token is dead.
    if (input.event === "end") await forget();
    return ok({ sent: true });
  }
  if (path === "/devices/grants" && request.method === "POST") {
    const input = await body(request, z.object({ grants: z.array(z.object({ deviceID: z.uuid(), hash: z.string().regex(/^[a-f0-9]{64}$/) }).strict()).max(20) }).strict());
    return ok(accepted(await room.grant(input.grants)));
  }
  if (path === "/offers" && request.method === "POST") {
    const input = await body(request, z.object({ pairingID: z.uuid(), expiresAt: z.number().finite() }).strict());
    const relayToken = token("");
    accepted(await room.saveOffer(input.pairingID, await digest(relayToken), input.expiresAt));
    return ok({ relayToken, endpoint: `${url.origin}/mobile/${row.id}` }, 201);
  }
  const approval = path.match(/^\/offers\/([a-f0-9-]{36})\/approve$/);
  if (approval && request.method === "POST") {
    const input = await body(request, z.object({ deviceID: z.uuid() }).strict());
    return ok(accepted(await room.approve(approval[1], input.deviceID)));
  }
  const device = path.match(/^\/devices\/([a-f0-9-]{36})$/);
  if (device && request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM mobile_push_tokens WHERE route_id=? AND device_id=?").bind(row.id, device[1]).run();
    await env.DB.prepare("DELETE FROM mobile_activity_tokens WHERE route_id=? AND device_id=?").bind(row.id, device[1]).run();
    return ok(await room.revoke(device[1]));
  }
  return null;
}
