// Public webhook addresses (ADR-0349). Squad API keeps what a service sends to
// https://squad.autohand.ai/v1/hooks/<id>/<secret>; this computer collects it
// and starts the automation. Nothing here runs, and nothing is asked of the
// network, until an automation has a public address.
import { createHash, randomBytes } from "node:crypto";
import { backgroundWorkAllowed, checkSwitch } from "../check-switches.mjs";
import { createSquadApi, squadApiUrl } from "../squad-cloud/client.mjs";

export const HOOK_POLL_MS = 20_000;
const MAX_ROUNDS = 60;
const fail = (message, status, code = "") => Object.assign(new Error(message), { status, code });

export const mintPublicHook = (previous = null) => ({ id: previous?.id || randomBytes(16).toString("hex"), secret: randomBytes(32).toString("base64url") });
export const publicHookUrl = (hook) => hook ? `${squadApiUrl()}/v1/hooks/${hook.id}/${hook.secret}` : "";

/**
 * `held()` lists the addresses automations have now ({ id, secret, kind }).
 * `deliver(event)` returns "done" when the event is finished with, or "wait"
 * to leave it for the next round.
 */
export function createPublicHooks(ctx, { held, deliver, fetchImpl = fetch, now = () => Date.now() }) {
  let session = null, timer = null, collecting = null;
  // Addresses this process has seen in use, so one that stops being used is removed.
  const used = new Set();
  const isHeld = (id) => held().some((hook) => hook.id === id);

  async function request(path, options = {}, retry = true) {
    let identity = null;
    try { identity = ctx.mobileRelayIdentity?.(); } catch { /* signed out */ }
    if (!identity?.token) throw fail("Sign in to Autohand to use a public URL.", 403, "hook_sign_in");
    const fingerprint = createHash("sha256").update(identity.token).digest("hex");
    if (session?.fingerprint !== fingerprint || Date.parse(session.expiresAt) <= now() + 60_000) {
      const made = await createSquadApi({ fetchImpl }).request("/v1/auth/exchange", { method: "POST", body: { identityToken: identity.token, deviceName: "Squad webhooks" } });
      session = { fingerprint, token: made.token, expiresAt: made.expiresAt };
    }
    try { return await createSquadApi({ fetchImpl, token: session.token }).request(path, options); }
    catch (error) {
      if (error.status !== 401) throw error;
      session = null;
      if (!retry) throw error;
      return request(path, options, false);
    }
  }

  async function register(hook) {
    try {
      await request(`/v1/hooks/${hook.id}`, { method: "PUT", body: { secretHash: createHash("sha256").update(hook.secret).digest("hex"), kind: hook.kind } });
    } catch (error) {
      if (error.code === "route_not_found") throw fail("Public URLs are not available yet.", 503, "hook_unavailable");
      if (error.status >= 400) throw error;
      throw fail("Squad could not reach its server, so nothing was changed. Try again when you are online.", 503, "hook_offline");
    }
  }

  // An address whose automation was deleted, turned off or changed trigger is
  // removed from the server. One missed here (offline, or Squad closed first)
  // collects nothing and is dropped by the server after 30 days.
  async function forgetUnused() {
    for (const id of [...used]) if (!isHeld(id)) {
      try { await request(`/v1/hooks/${id}`, { method: "DELETE" }); used.delete(id); } catch { /* next round */ }
    }
  }

  async function collect() {
    if (collecting) return collecting;
    collecting = (async () => {
      let finished = 0;
      for (let round = 0; round < MAX_ROUNDS; round += 1) {
        const hooks = held(), ids = new Set(hooks.map((hook) => hook.id));
        if (!round) await forgetUnused();
        if (!hooks.length) break;
        const { events = [], missing = [] } = await request("/v1/hooks/collect", { method: "POST", body: { ids: [...ids] } });
        for (const hook of hooks) if (missing.includes(hook.id)) await register(hook);
        let progress = false;
        for (const event of events) {
          if (await deliver(event) !== "done") continue;
          await request(`/v1/hooks/events/${event.id}`, { method: "DELETE" });
          progress = true; finished += 1;
        }
        if (!progress) break;
      }
      return finished;
    })().finally(() => { collecting = null; });
    return collecting;
  }

  /** Starts or stops the timer to match what automations have; safe to call after any change. */
  function sync() {
    if (!backgroundWorkAllowed("hooks")) return;
    for (const hook of held()) used.add(hook.id);
    if (!used.size) { if (timer) clearInterval(timer); timer = null; return; }
    if (!timer) { timer = setInterval(run, Number(checkSwitch("AUTOHAND_SQUAD_HOOK_POLL_MS")) || HOOK_POLL_MS); timer.unref?.(); run(); }
    else if ([...used].some((id) => !isHeld(id))) run();
  }
  let quiet = "", again = false;
  function run() {
    // A change made during a round needs one more after it.
    if (collecting) { again = true; return; }
    collect().then(() => { quiet = ""; if (!used.size) sync(); }).catch((error) => {
      // Offline for a night is one line in the log, not thousands.
      if (quiet !== error.message) ctx.logEvent?.(ctx.SEVERITY?.WARN, `public webhooks not collected: ${error.message}`, { "event.name": "routine.hooks.collect_failed" });
      quiet = error.message;
    }).finally(() => { if (again) { again = false; run(); } });
  }
  return { register, collect, sync };
}
