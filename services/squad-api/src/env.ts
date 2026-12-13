import type { InferEnv } from "cf/config";
import type config from "../cloudflare.config.js";
// MARKETPLACE is bound only once its database exists (see the config). Code
// past the `unopened` guard in marketplace.ts may treat it as present.
export type Env = Omit<InferEnv<typeof config.worker>, "MARKETPLACE" | "MARKETPLACE_ADMIN_TOKEN" | "EMAIL_SENDING_TOKEN" | "APNS_KEY_ID" | "APNS_PRIVATE_KEY"> & { SQUAD_MAILBOX?: string; SQUAD_MAILBOX_TTL_MS?: string; MARKETPLACE: D1Database; MARKETPLACE_ADMIN_TOKEN?: string; EMAIL_SENDING_TOKEN?: string; APNS_KEY_ID?: string; APNS_PRIVATE_KEY?: string };
