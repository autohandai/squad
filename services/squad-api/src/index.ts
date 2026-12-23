import { z } from "zod";
import type { Env } from "./env.js";
import { authenticate, exchangeIdentity } from "./auth.js";
import { ApiError, body, ok, requireValue } from "./http.js";
import { tenantRoutes, workspace } from "./tenants.js";
import { memoryRoutes } from "./memory.js";
import { releaseRoutes } from "./releases.js";
import { idSchema, nameSchema } from "./schema.js";
import { agentRoutes } from "./agents.js";
import { profileRoutes } from "./profiles.js";
import { accountMemberRoutes } from "./account-members.js";
import { availableOwners } from "./owners.js";
import { backupJsonSchema } from "@autohand/squad-portable";
import { mobileRelayRoutes, publicMobileRelay } from "./mobile-relay.js";
import { cleanAgentMail, mailboxRoutes, receiveAgentMail } from "./mailboxes.js";
import { cleanHookEvents, hookRoutes, publicHookRoutes } from "./hooks.js";
import { cleanMarketplace, isPublicMarketplaceRead, isSiteReport, publicMarketplaceRoutes, publisherMarketplaceRoutes } from "./marketplace.js";
export { MobileRelay } from "./mobile-relay.js";

async function route(request: Request, env: Env, url: URL, ctx: ExecutionContext): Promise<Response> {
  if (url.pathname === "/health" && request.method === "GET") return ok({ service: "squad-api", apiVersion: 1 });
  if (url.pathname === "/schemas/squad-backup-v1.json" && request.method === "GET") return Response.json(backupJsonSchema(), { headers: { "cache-control": "public, max-age=86400" } });
  const release = await releaseRoutes(request, env, url); if (release) return release;
  if (url.pathname === "/v1/auth/exchange" && request.method === "POST") return exchangeIdentity(request, env);
  const phone = await publicMobileRelay(request, env, url, ctx); if (phone) return phone;
  const hook = await publicHookRoutes(request, env, url); if (hook) return hook;
  const marketplace = await publicMarketplaceRoutes(request, env, url); if (marketplace) return marketplace;
  const account = await accountMemberRoutes(request, env, url); if (account) return account;
  const user = await authenticate(request, env);
  const publishing = await publisherMarketplaceRoutes(request, env, user, url); if (publishing) return publishing;
  const relay = await mobileRelayRoutes(request, env, user, url, ctx); if (relay) return relay;
  if (url.pathname === "/v1/owners" && request.method === "GET") return ok({ owners: await availableOwners(request, env, user) });
  const mail = await mailboxRoutes(request, env, user, url); if (mail) return mail;
  const hooks = await hookRoutes(request, env, user, url); if (hooks) return hooks;
  const profiles = await profileRoutes(request, env, user, url); if (profiles) return profiles;
  const agents = await agentRoutes(request, env, user, url); if (agents) return agents;
  if (url.pathname === "/v1/me" && request.method === "GET") return ok({ id: user.id, issuer:user.issuer,subject:user.subject,email: user.email, displayName: user.displayName });
  if (url.pathname === "/v1/auth/session" && request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM sessions WHERE id=? AND user_id=?").bind(user.sessionId, user.id).run(); return ok({ signedOut: true });
  }
  if (url.pathname === "/v1/auth/sessions" && request.method === "GET") return ok((await env.DB.prepare("SELECT id,label,created_at AS createdAt,expires_at AS expiresAt FROM sessions WHERE user_id=? AND expires_at>? ORDER BY created_at DESC").bind(user.id, new Date().toISOString()).all()).results);
  const session = url.pathname.match(/^\/v1\/auth\/sessions\/([a-f0-9-]{36})$/);
  if (session && request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM sessions WHERE id=? AND user_id=?").bind(session[1], user.id).run(); return ok({ id: session[1] });
  }
  const memory = await memoryRoutes(request, env, user, url); if (memory) return memory;
  const devices = url.pathname.match(/^\/v1\/tenants\/([a-f0-9-]{36})\/workspaces\/([a-f0-9-]{36})\/devices$/);
  if (devices && request.method === "POST") {
    const [, tenant, space] = devices;
    await workspace(env, user, tenant, space, true);
    const input = await body(request, z.object({ id: idSchema, label: nameSchema }).strict());
    const now = new Date().toISOString();
    const result = await env.DB.prepare(`INSERT INTO devices(id,tenant_id,workspace_id,user_id,label,created_at,last_seen_at) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(tenant_id,workspace_id,id) DO UPDATE SET label=excluded.label,last_seen_at=excluded.last_seen_at WHERE devices.user_id=excluded.user_id`)
      .bind(input.id, tenant, space, user.id, input.label, now, now).run();
    requireValue(result.meta.changes, 409, "device_conflict", "This device identity belongs to another member.");
    return ok({ ...input, tenantId: tenant, workspaceId: space, lastSeenAt: now });
  }
  if (devices && request.method === "GET") {
    await workspace(env, user, devices[1], devices[2]);
    return ok((await env.DB.prepare("SELECT id,label,user_id AS userId,last_seen_at AS lastSeenAt FROM devices WHERE tenant_id=? AND workspace_id=? ORDER BY last_seen_at DESC LIMIT 200").bind(devices[1], devices[2]).all()).results);
  }
  const tenant = await tenantRoutes(request, env, user, url.pathname); if (tenant) return tenant;
  throw new ApiError(404, "route_not_found", "Squad API route not found.");
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const requestId = crypto.randomUUID(); const url = new URL(request.url);
    const origin = request.headers.get("origin");
    const publicRelease = request.method === "GET" && (/^\/v1\/releases\/(stable|nightly)\/manifest$/.test(url.pathname) || url.pathname === "/schemas/squad-backup-v1.json" || isPublicMarketplaceRead(request.method, url.pathname));
    const siteReport = isSiteReport(request.method, url.pathname, origin, env.MARKETPLACE_SITE_ORIGINS);
    let response: Response;
    try {
      requireValue(!origin || origin === env.WEB_ORIGIN || publicRelease || siteReport, 403, "origin_denied", "This browser origin is not allowed.");
      response = request.method === "OPTIONS"
        ? new Response(null, { status: 204 })
        : await route(request, env, url, ctx);
    } catch (error) {
      const known = error instanceof ApiError;
      const status = known ? error.status : 500;
      if (status >= 500) console.error(JSON.stringify({ event: "request.failed", requestId, status }));
      response = Response.json({ success: false, error: { code: known ? error.code : "internal_error", message: known ? error.message : "Squad could not complete this request.", ...(known && error.details ? { details: error.details } : {}) }, requestId }, { status });
    }
    if (response.status === 101) return response;
    response.headers.set("x-request-id", requestId);
    response.headers.set("x-content-type-options", "nosniff");
    response.headers.set("referrer-policy", "no-referrer");
    if (!response.headers.has("cache-control")) response.headers.set("cache-control", "no-store");
    if (origin === env.WEB_ORIGIN || publicRelease || siteReport) {
      response.headers.set("access-control-allow-origin", publicRelease ? "*" : origin || env.WEB_ORIGIN);
      response.headers.set("vary", "Origin");
      response.headers.set("access-control-allow-methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
      response.headers.set("access-control-allow-headers", "Authorization,Content-Type,Idempotency-Key,If-None-Match,X-Autohand-Identity");
      response.headers.set("access-control-expose-headers", "ETag,X-Request-Id,Content-Disposition");
    }
    return response;
  },
  async scheduled(_event, env): Promise<void> {
    const now = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare("DELETE FROM auth_limits WHERE expires_at<?").bind(now),
      env.DB.prepare("DELETE FROM sessions WHERE expires_at<?").bind(now),
      env.DB.prepare("DELETE FROM invitations WHERE expires_at<?").bind(now),
      env.DB.prepare("DELETE FROM owned_exports WHERE expires_at<? AND retained_at IS NULL").bind(now),
    ]);
    await cleanMarketplace(env);
    await cleanAgentMail(env);
    await cleanHookEvents(env);
  },
  // Email Routing for the agent mail domain (ADR-0262): keep it for the member,
  // or bounce it with a reason.
  async email(message, env): Promise<void> {
    const raw = await new Response(message.raw).arrayBuffer();
    const result = await receiveAgentMail(env, { to: message.to, from: message.from, raw });
    if (!result.stored) message.setReject(result.reason);
  },
} satisfies ExportedHandler<Env>;
