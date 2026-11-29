// Links a paired phone's onboarding answers to the Autohand account signed in
// here (ADR-0292; site ADR-0003; squad-mobile ADR-0027). The phone sends its
// onboarding install id over the host contract (`onboarding.link`, 0.14);
// this computer posts it to autohand.ai with the account's credential, which
// never leaves this computer for the phone. A link the site confirmed for the
// same account is remembered, so a phone that asks again on every connect
// costs nothing; another account signing in here links again (latest wins
// on the site).
import { join } from "node:path";
import { readPersistentJson, writePersistentJson } from "./persistent-json.mjs";

export const INSTALL_ID = /^[A-Za-z0-9-]{8,64}$/;
const KEEP = 64;
const RETRY_MS = 60_000;

const fail = (message, status = 503, code = "onboarding_link_unavailable") => Object.assign(new Error(message), { status, code });

/** autohand.ai, or a loopback site for checks (AUTOHAND_SITE_URL). */
export function siteOrigin(value = process.env.AUTOHAND_SITE_URL || "https://autohand.ai") {
  const url = new URL(value);
  const loopback = url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !loopback) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw fail("The Autohand site must be an HTTPS origin or a loopback development server.", 500, "site_origin_invalid");
  }
  return url.origin;
}

/**
 * `identity()` is the route context's `mobileRelayIdentity`: { token, actorID }
 * for the signed-in account, throwing or null when there is none.
 */
export function createOnboardingLink({ identity, stateDir, fetchImpl = fetch, origin = siteOrigin(), now = () => Date.now() }) {
  const file = join(stateDir, "onboarding-links.json");
  const attempts = new Map();

  function account() {
    let current;
    try { current = identity(); } catch { current = null; }
    if (!current?.token || !current?.actorID) throw fail("Sign in to Autohand on this computer to link your answers.", 403, "onboarding_link_sign_in");
    return current;
  }

  async function link(installId) {
    if (typeof installId !== "string" || !INSTALL_ID.test(installId)) throw fail("That install id is not valid.", 400, "invalid_install_id");
    const { token, actorID } = account();
    const saved = await readPersistentJson(file, { version: 1, links: {} });
    if (saved.links?.[installId]?.actorID === actorID) return { linked: true, cached: true };

    const key = `${installId}|${actorID}`;
    const last = attempts.get(key) || 0;
    if (now() - last < RETRY_MS) throw fail("Squad is already linking these answers. It tries again in a minute.", 429, "onboarding_link_retry_later");
    attempts.set(key, now());

    let response;
    try {
      response = await fetchImpl(`${origin}/api/squad/onboarding/link`, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
        headers: { authorization: `Bearer ${token}`, accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ installId }),
      });
    } catch {
      throw fail("autohand.ai can't be reached from this computer right now.");
    }
    let body = null;
    try { body = await response.json(); } catch { /* status decides */ }
    if (response.status === 401) throw fail("Sign in to Autohand again on this computer to link your answers.", 403, "onboarding_link_sign_in");
    if (response.status === 403) throw fail("This Autohand account can't link answers.", 403, "onboarding_link_refused");
    if (response.status === 400) throw fail("autohand.ai refused that install id.", 400, "invalid_install_id");
    if (!response.ok || body?.success !== true) throw fail("autohand.ai couldn't link the answers right now.", response.status === 429 ? 429 : 503);

    attempts.delete(key);
    const links = { ...(saved.links || {}), [installId]: { actorID, at: new Date(now()).toISOString() } };
    const kept = Object.fromEntries(Object.entries(links).sort((a, b) => String(b[1].at).localeCompare(String(a[1].at))).slice(0, KEEP));
    await writePersistentJson(file, { version: 1, links: kept });
    return { linked: true, cached: false };
  }

  return { link };
}
