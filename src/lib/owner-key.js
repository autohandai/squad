// Squad's owner key in its own window (ADR-0305). The Squad app hands the key
// to its main and Quick Chat windows over a Tauri command; the page keeps it
// in this module and sends it with every change it asks the bridge for. A
// plain browser has no key and stays read-only until paired (step d).
//
// Installed once, before the app renders: every same-origin write through
// fetch carries the key, whichever part of the app makes it.

const OWNER_HEADER = "x-squad-owner";
// Reads that carry a secret of the person's; the bridge leaves it out for others.
const OWNER_READS = ["/api/remote-access/status"];
const WRITE = (method) => !["GET", "HEAD", "OPTIONS"].includes(String(method || "GET").toUpperCase());

let key = "";
let reason = "";
let loading = null;

/** The Tauri command, in Squad's app only. */
const tauriInvoke = () => globalThis.window?.__TAURI_INTERNALS__?.invoke;

/** Ask the app for the key again (the service may have restarted with a new one). */
export function loadOwnerKey({ invoke = tauriInvoke() } = {}) {
  if (typeof invoke !== "function") { key = ""; reason = "browser"; loading = null; return Promise.resolve(""); }
  loading = Promise.resolve()
    .then(() => invoke("squad_owner_key"))
    .then((value) => { key = typeof value === "string" && /^[a-f0-9]{64}$/.test(value) ? value : ""; reason = key ? "" : "Squad's app gave this window no key."; return key; })
    .catch((error) => { key = ""; reason = typeof error === "string" ? error : error?.message || "Squad's app could not give this window its key."; return ""; });
  return loading;
}

/** Why this window can't save, or "" when it can. "browser" for a plain browser. */
export const ownerKeyProblem = () => reason;
export const hasOwnerKey = () => Boolean(key);
/** Settles once the app has answered (or there is no app). */
export const ownerKeyReady = () => loading || Promise.resolve("");

function sameOrigin(input) {
  try {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url, globalThis.location?.href);
    return url.origin === globalThis.location?.origin && url.pathname.startsWith("/api/");
  } catch { return false; }
}

function ownerRead(input) {
  try { return OWNER_READS.includes(new URL(typeof input === "string" || input instanceof URL ? input : input.url, globalThis.location?.href).pathname); } catch { return false; }
}

/** Wrap fetch so same-origin writes carry the key, and retry once with a fresh key. */
export function installOwnerKey({ target = globalThis, invoke = tauriInvoke() } = {}) {
  if (target.__squadOwnerKeyInstalled) return;
  target.__squadOwnerKeyInstalled = true;
  const original = target.fetch.bind(target);
  void loadOwnerKey({ invoke });
  const send = async (input, init) => {
    if (loading) await loading;
    const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
    if (key) headers.set(OWNER_HEADER, key);
    return original(input, { ...init, headers });
  };
  target.fetch = async (input, init = {}) => {
    const method = init.method || (input instanceof Request ? input.method : "GET");
    if (!sameOrigin(input) || (!WRITE(method) && !ownerRead(input))) return original(input, init);
    const response = await send(input, init);
    // The daemon restarted with new keys: ask once more, then let the caller
    // see the refusal and its reason (ADR-0305 step e).
    if (response.status === 401 && typeof invoke === "function" && !(init.body instanceof ReadableStream)) {
      const failure = await response.clone().json().catch(() => null);
      if (failure?.code === "owner_required") { await loadOwnerKey({ invoke }); if (key) return send(input, init); }
    }
    return response;
  };
}
