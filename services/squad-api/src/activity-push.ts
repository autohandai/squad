// Live Activity pushes for a paired phone (ADR-0329, on ADR-0324's path).
//
// A member's running task shows on the phone's Lock Screen and in the
// Dynamic Island. While Squad is closed the computer asks this Worker to
// update it. iOS reads a Live Activity push before any code of the app runs,
// so its content cannot be sealed the way a notification's is. What passes
// here is therefore limited by schema to what is not private: a state, a
// stage from a fixed list, step counts, times, and a hash standing for the
// member. A computer cannot put a name or a sentence on a lock screen.
import { z } from "zod";
import type { Env } from "./env.js";
import { providerToken, PushUnavailable, type ApnsEnvironment } from "./push.js";

export const activityPhases = ["working", "waiting", "done", "failed", "stopped"] as const;
// Keep in step with `STAGES` in server/member-activity.mjs and squad-mobile `ActivityStage`.
export const activityStages = ["thinking", "reading", "editing", "running", "testing", "searching", "computer", "planning", "delegating", "writing"] as const;

const purpose = z.string().regex(/^(activity-start|activity:[a-f0-9]{32})$/);
export const activityTokenSchema = z.union([
  z.object({ purpose, token: z.string().regex(/^[a-f0-9]{64,400}$/), environment: z.enum(["sandbox", "production"]) }).strict(),
  z.object({ purpose, token: z.null() }).strict(),
]);
export const activityPushSchema = z.object({
  pushID: z.uuid(),
  event: z.enum(["start", "update", "end"]),
  // Which member, as a hash of computer and member id; never a name.
  key: z.string().regex(/^[a-f0-9]{32}$/),
  state: z.object({
    phase: z.enum(activityPhases), stage: z.enum(activityStages),
    stepsDone: z.number().int().min(0).max(99).optional(), stepsTotal: z.number().int().min(2).max(99).optional(),
    startedAt: z.number().int().positive(), endedAt: z.number().int().positive().optional(),
  }).strict(),
  // 5: a step or a stage (Apple does not count these against the app). 10: a start, a wait, a result.
  priority: z.union([z.literal(5), z.literal(10)]),
  staleAt: z.number().int().positive().optional(),
  dismissAt: z.number().int().positive().optional(),
}).strict();
export type ActivityPush = z.infer<typeof activityPushSchema>;

/** The Swift type a push-to-start names; it must be the app's `ActivityAttributes` type. */
export const ATTRIBUTES_TYPE = "SquadActivityAttributes";

/** The JSON Apple receives. Fixed words where words are needed at all. */
export function activityPayload(request: ActivityPush, now = Math.floor(Date.now() / 1000)): Record<string, unknown> {
  const waiting = request.event === "update" && request.state.phase === "waiting" && request.priority === 10;
  return {
    aps: {
      timestamp: now,
      event: request.event,
      "content-state": request.state,
      ...(request.staleAt ? { "stale-date": request.staleAt } : {}),
      ...(request.event === "end" && request.dismissAt ? { "dismissal-date": request.dismissAt } : {}),
      // Starting an activity by push requires an alert; the phone's own view
      // replaces it at once with the member's name and face.
      ...(request.event === "start" ? { "attributes-type": ATTRIBUTES_TYPE, attributes: { key: request.key }, alert: { title: "Squad", body: "A member started working." } } : {}),
      // A wait lights the screen; a step does not.
      ...(waiting ? { alert: { title: "Squad", body: "A member is waiting for you.", sound: "default" } } : {}),
    },
  };
}

export const activityPurpose = (request: Pick<ActivityPush, "event" | "key">) => request.event === "start" ? "activity-start" : `activity:${request.key}`;

/** One POST to APNs with push type `liveactivity`. `gone`: Apple no longer takes the token. */
export async function sendActivityToApple(env: Pick<Env, "APNS_KEY_ID" | "APNS_PRIVATE_KEY" | "APNS_TEAM_ID" | "APNS_TOPIC">, target: { token: string; environment: ApnsEnvironment },
  request: ActivityPush, fetcher: typeof fetch = fetch): Promise<{ status: number; reason: string; gone: boolean }> {
  const topic = env.APNS_TOPIC || "";
  if (!/^[A-Za-z0-9.-]{3,255}$/.test(topic)) throw new PushUnavailable("APNS_TOPIC is not set.");
  const now = Math.floor(Date.now() / 1000);
  const body = JSON.stringify(activityPayload(request, now));
  const host = target.environment === "sandbox" ? "api.sandbox.push.apple.com" : "api.push.apple.com";
  // An update that arrives after the next one would only be wrong: short lived. A result may wait an hour for the phone.
  const expires = now + (request.event === "end" ? 3600 : 300);
  const attempt = async (force: boolean) => fetcher(`https://${host}/3/device/${target.token}`, {
    method: "POST",
    headers: {
      authorization: `bearer ${await providerToken(env, undefined, force)}`,
      "content-type": "application/json",
      "apns-push-type": "liveactivity",
      "apns-topic": `${topic}.push-type.liveactivity`,
      "apns-priority": String(request.priority),
      "apns-expiration": String(expires),
      "apns-id": request.pushID,
    },
    body,
    signal: AbortSignal.timeout(10_000),
  });
  const reasonOf = async (response: Response) => {
    if (response.ok) return "ok";
    try { const value = await response.json<{ reason?: unknown }>(); return typeof value?.reason === "string" && /^[A-Za-z]{1,80}$/.test(value.reason) ? value.reason : `http_${response.status}`; }
    catch { return `http_${response.status}`; }
  };
  let response = await attempt(false), reason = await reasonOf(response);
  if (response.status === 403 && (reason === "ExpiredProviderToken" || reason === "InvalidProviderToken")) { response = await attempt(true); reason = await reasonOf(response); }
  const gone = response.status === 410 || (response.status === 400 && (reason === "BadDeviceToken" || reason === "DeviceTokenNotForTopic"));
  return { status: response.status, reason, gone };
}
