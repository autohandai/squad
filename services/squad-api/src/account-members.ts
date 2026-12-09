// A person's members across their own Squad and their teams', for the account
// pages on autohand.ai (ADR-0332). The website's server sends the person's
// Autohand credential in X-Autohand-Identity; no Squad session is made. Any
// browser origin is refused, so only a server holding the credential can ask.
// Removal is the same revision-checked tombstone as PUT .../profiles/:id with
// `content: null`: copies already on a computer stay there (ADR-0280).
import { z } from "zod";
import type { Env } from "./env.js";
import { identityPrincipal } from "./auth.js";
import { availableOwners } from "./owners.js";
import { PROFILE_LIMIT, profileRoutes } from "./profiles.js";
import { body, ok, requireValue } from "./http.js";

// D1 binds at most 100 parameters; the personal owner and up to 49 teams.
const OWNER_LIMIT = 50;
type Row = { owner_key: string; id: string; revision: number; content: string; updated_at: string };

/* What the account page shows: never instructions, personality or voice. */
function summary(row: Row) {
  const content = JSON.parse(row.content);
  return {
    id: row.id, revision: row.revision, updatedAt: row.updated_at,
    name: content.name, role: content.role, description: content.description, avatar: content.avatar,
    skills: Array.isArray(content.skills) ? content.skills.length : 0,
    ...(content.source ? { source: content.source } : {}),
  };
}

export async function accountMemberRoutes(request: Request, env: Env, url: URL): Promise<Response | null> {
  const match = url.pathname.match(/^\/v1\/account\/members(?:\/([^/]+))?$/);
  if (!match) return null;
  requireValue(!request.headers.get("origin"), 403, "origin_denied", "This browser origin is not allowed.");
  const identity = request.headers.get("x-autohand-identity") || "";
  const { user, profile } = await identityPrincipal(identity, env);

  if (!match[1]) {
    requireValue(request.method === "GET", 405, "method_not_allowed", "List members with GET.");
    const owners = (await availableOwners(request, env, user, profile)).slice(0, OWNER_LIMIT);
    const rows = (await env.DB.prepare(`SELECT owner_key,id,revision,content,updated_at FROM member_profiles
      WHERE deleted=0 AND content IS NOT NULL AND owner_key IN (${owners.map(() => "?").join(",")})
      ORDER BY updated_at DESC LIMIT ?`).bind(...owners.map(owner => owner.key), PROFILE_LIMIT * owners.length).all<Row>()).results;
    return ok({ owners: owners.map(owner => ({
      kind: owner.owner.kind, id: owner.owner.id, label: owner.label, canWrite: owner.canWrite,
      members: rows.filter(row => row.owner_key === owner.key).map(summary),
    })) });
  }

  requireValue(request.method === "DELETE", 405, "method_not_allowed", "Remove a member with DELETE.");
  const { baseRevision } = await body(request, z.object({ baseRevision: z.number().int().positive().safe() }).strict(), 1024);
  const team = url.searchParams.get("team");
  const path = team ? `/v1/teams/${encodeURIComponent(team)}/profiles/${match[1]}` : `/v1/users/me/profiles/${match[1]}`;
  const inner = new Request(new URL(path, url), { method: "PUT", body: JSON.stringify({ baseRevision, content: null }), headers: {
    "content-type": "application/json", "x-autohand-identity": identity, "idempotency-key": request.headers.get("idempotency-key") || "",
  } });
  return (await profileRoutes(inner, env, user, new URL(inner.url)))!;
}
