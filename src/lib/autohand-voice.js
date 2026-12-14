// Autohand Voice in the browser (ADR-0260): the composer's mic asks this
// computer's bridge to record and transcribe on-device (Parakeet), instead of
// the browser's speech service or the Mac's own dictation.
import { ownershipFetch } from "@/lib/ownership-client";

async function call(path, method = "GET", owner) {
  const response = await ownershipFetch(path, { method, cache: "no-store", keepalive: path === "/api/dictation/cancel", headers: { accept: "application/json", ...(owner ? { "x-squad-recording": owner } : {}) } });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.success) throw Object.assign(new Error(payload?.error || "Autohand Voice did not answer."), { code: payload?.code || "", status: response.status });
  return payload.data;
}

let statusRequest = null;
/** Cached for the page: whether this computer has on-device voice. */
export function voiceStatus({ fresh = false } = {}) {
  if (!statusRequest || fresh) {
    const request = call("/api/dictation/status").catch(error => {
      if (statusRequest === request) statusRequest = null;
      return { available: false, reason: error.message };
    });
    statusRequest = request;
  }
  return statusRequest;
}
export const prepareVoice = () => call("/api/dictation/prepare", "POST");
export const voiceLevels = owner => call("/api/dictation/levels", "GET", owner);
export const startVoice = owner => call("/api/dictation/start", "POST", owner);
export const stopVoice = owner => call("/api/dictation/stop", "POST", owner);
export const cancelVoice = owner => call("/api/dictation/cancel", "POST", owner);

/** Where spoken text goes: after what was typed, with one space between. */
export function appendSpoken(draft, spoken) {
  const typed = String(draft || "");
  const heard = String(spoken || "").trim();
  if (!heard) return typed;
  if (!typed) return heard;
  return /\s$/.test(typed) ? `${typed}${heard}` : `${typed} ${heard}`;
}
