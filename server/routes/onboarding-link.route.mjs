// POST /api/onboarding/link {installId} — a paired phone's onboarding answers
// linked to the account signed in here (ADR-0292). Called by the phone host
// (`onboarding.link`, contract 0.14); the credential stays on this computer.
import { createOnboardingLink } from "../onboarding-link.mjs";

export const name = "onboarding-link";
let service = null;

export async function handle(req, res, url, ctx) {
  if (url.pathname !== "/api/onboarding/link" || req.method !== "POST") return false;
  try {
    service ||= ctx.onboardingLink || createOnboardingLink({ identity: () => ctx.mobileRelayIdentity?.(), stateDir: ctx.squadStateDir });
    const body = await ctx.readBody(req);
    ctx.json(res, 200, { success: true, data: await service.link(body?.installId) });
  } catch (error) {
    const status = Number(error?.status) >= 400 && Number(error?.status) <= 599 ? Number(error.status) : 500;
    // Never 401/409: the window reads those as the Autohand account changing.
    ctx.json(res, status === 401 || status === 409 ? 503 : status, { success: false, error: error?.message || "The answers could not be linked.", code: error?.code || "" });
  }
  return true;
}
