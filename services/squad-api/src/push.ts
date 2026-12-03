// Notifications for a paired phone (ADR-0324).
//
// The computer asks; this Worker sends to Apple. What the person reads comes
// from the computer sealed with a key only that computer and that phone hold
// (derived from the pairing's device key), so neither this Worker nor Apple
// ever sees a member's name, a command or a reply. The visible text below is
// fixed per kind: a computer can never choose the words the lock screen
// shows when the phone cannot open the sealed part.
import { z } from "zod";
import type { Env } from "./env.js";

export const pushKinds = ["permission", "question", "reply"] as const;
export type PushKind = typeof pushKinds[number];
export type ApnsEnvironment = "sandbox" | "production";

export const pushTokenSchema = z.object({
  token: z.string().regex(/^[a-f0-9]{64,200}$/),
  environment: z.enum(["sandbox", "production"]),
}).strict();
export const pushRequestSchema = z.object({
  kind: z.enum(pushKinds),
  pushID: z.uuid(),
  // A card the phone can answer from the notification (`permission:<id>`).
  // Opaque to everyone but the computer that issued it.
  cardID: z.string().regex(/^[A-Za-z0-9:_.-]{3,200}$/).optional(),
  // Groups one member's notifications; a hash, not the member's id.
  thread: z.string().regex(/^[a-f0-9]{16,64}$/),
  // AES-GCM under the phone's notification key, base64. Bounded so the whole
  // payload stays under APNs' 4 KB.
  sealed: z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/).min(40).max(2400),
}).strict();
export type PushRequest = z.infer<typeof pushRequestSchema>;

// `pushType` is Apple's apns-push-type. Every kind is an alert today; a Live
// Activity kind would say `liveactivity` and gets its own topic (ADR-0324,
// "The seam").
type ApnsPushType = "alert" | "liveactivity";
const VISIBLE: Record<PushKind, { body: string; category: string; level: string; relevance: number; ttl: number; pushType: ApnsPushType }> = {
  // The engine waits an hour for a decision (ADR-0161); after that the
  // notification can only be wrong.
  permission: { body: "A member is asking for permission.", category: "SQUAD_PERMISSION", level: "time-sensitive", relevance: 1, ttl: 3600, pushType: "alert" },
  question: { body: "A member is waiting for your answer.", category: "SQUAD_QUESTION", level: "active", relevance: 0.8, ttl: 3600, pushType: "alert" },
  reply: { body: "A member replied.", category: "SQUAD_REPLY", level: "active", relevance: 0.5, ttl: 86_400, pushType: "alert" },
};

/** The JSON Apple receives. Only fixed words, opaque ids and the sealed part. */
export function apnsPayload(request: PushRequest, computerID: string): Record<string, unknown> {
  const visible = VISIBLE[request.kind];
  return {
    aps: {
      alert: { title: "Squad", body: visible.body },
      sound: "default",
      category: visible.category,
      "thread-id": request.thread,
      // The phone's service extension opens the sealed part and replaces
      // the words above with the member's name and question.
      "mutable-content": 1,
      "interruption-level": visible.level,
      "relevance-score": visible.relevance,
    },
    squad: { v: 1, kind: request.kind, computerID, pushID: request.pushID, ...(request.cardID ? { cardID: request.cardID } : {}), sealed: request.sealed },
  };
}

export class PushUnavailable extends Error {}

const base64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
function pkcs8(pem: string): Uint8Array {
  const text = pem.replace(/\\n/g, "\n").replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "").replace(/\s+/g, "");
  if (!text) throw new PushUnavailable("APNS_PRIVATE_KEY is empty.");
  return Uint8Array.from(atob(text), character => character.charCodeAt(0));
}

// Apple refuses a provider token refreshed more than once in 20 minutes and
// one older than an hour; one per isolate, reused for 40 minutes.
let cached: { fingerprint: string; issuedAt: number; token: string } | null = null;
const REUSE_SECONDS = 40 * 60;
export function resetProviderToken(): void { cached = null; }

export async function providerToken(env: Pick<Env, "APNS_KEY_ID" | "APNS_PRIVATE_KEY" | "APNS_TEAM_ID">, now = Math.floor(Date.now() / 1000), force = false): Promise<string> {
  const keyID = env.APNS_KEY_ID || "", teamID = env.APNS_TEAM_ID || "", privateKey = env.APNS_PRIVATE_KEY || "";
  if (!/^[A-Z0-9]{10}$/.test(keyID) || !/^[A-Z0-9]{10}$/.test(teamID) || !privateKey) throw new PushUnavailable("APNs is not configured.");
  const fingerprint = `${teamID}:${keyID}:${privateKey.length}:${privateKey.slice(-24)}`;
  if (!force && cached?.fingerprint === fingerprint && now - cached.issuedAt < REUSE_SECONDS) return cached.token;
  const encode = (value: unknown) => base64Url(new TextEncoder().encode(JSON.stringify(value)));
  const input = `${encode({ alg: "ES256", kid: keyID })}.${encode({ iss: teamID, iat: now })}`;
  let key: CryptoKey;
  try { key = await crypto.subtle.importKey("pkcs8", pkcs8(privateKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]); }
  catch { throw new PushUnavailable("APNS_PRIVATE_KEY is not a P-256 key."); }
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(input)));
  cached = { fingerprint, issuedAt: now, token: `${input}.${base64Url(signature)}` };
  return cached.token;
}

export type ApnsResult = { status: number; reason: string; apnsID: string };

/**
 * One POST to APNs. A token Apple calls gone (410, or 400 BadDeviceToken /
 * DeviceTokenNotForTopic) is reported as `gone` so the caller forgets it.
 */
export async function sendToApple(env: Pick<Env, "APNS_KEY_ID" | "APNS_PRIVATE_KEY" | "APNS_TEAM_ID" | "APNS_TOPIC">, target: { token: string; environment: ApnsEnvironment },
  request: PushRequest, computerID: string, fetcher: typeof fetch = fetch): Promise<ApnsResult & { gone: boolean }> {
  const topic = env.APNS_TOPIC || "";
  if (!/^[A-Za-z0-9.-]{3,255}$/.test(topic)) throw new PushUnavailable("APNS_TOPIC is not set.");
  const body = JSON.stringify(apnsPayload(request, computerID));
  if (new TextEncoder().encode(body).byteLength > 4096) return { status: 413, reason: "PayloadTooLarge", apnsID: request.pushID, gone: false };
  const host = target.environment === "sandbox" ? "api.sandbox.push.apple.com" : "api.push.apple.com";
  const { ttl, pushType } = VISIBLE[request.kind];
  const attempt = async (force: boolean) => fetcher(`https://${host}/3/device/${target.token}`, {
    method: "POST",
    headers: {
      authorization: `bearer ${await providerToken(env, undefined, force)}`,
      "content-type": "application/json",
      "apns-push-type": pushType,
      "apns-topic": pushType === "alert" ? topic : `${topic}.push-type.${pushType}`,
      "apns-priority": "10",
      "apns-expiration": String(Math.floor(Date.now() / 1000) + ttl),
      "apns-id": request.pushID,
    },
    body,
    signal: AbortSignal.timeout(10_000),
  });
  let response = await attempt(false);
  let reason = await reasonOf(response);
  // A provider token Apple stopped accepting (rotated key, clock skew): mint
  // one more and try once.
  if (response.status === 403 && (reason === "ExpiredProviderToken" || reason === "InvalidProviderToken")) {
    response = await attempt(true); reason = await reasonOf(response);
  }
  const gone = response.status === 410 || (response.status === 400 && (reason === "BadDeviceToken" || reason === "DeviceTokenNotForTopic"));
  return { status: response.status, reason: response.ok ? "ok" : reason, apnsID: response.headers.get("apns-id") || request.pushID, gone };
}

async function reasonOf(response: Response): Promise<string> {
  if (response.ok) return "ok";
  try {
    const value = await response.json<{ reason?: unknown }>();
    return typeof value?.reason === "string" && /^[A-Za-z]{1,80}$/.test(value.reason) ? value.reason : `http_${response.status}`;
  } catch { return `http_${response.status}`; }
}
