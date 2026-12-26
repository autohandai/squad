// Harness (execution engine) helpers shared by member creation, the profile
// Harness section, launch preflight, and the sidebar.

import { REMOVED_ENGINES } from "./removed-engines.js";

export const DEFAULT_HARNESS_ID = "autohand";
export const HARNESS_SCHEMA_VERSION = 1;

export const HARNESS_OPTIONS = [
  { id: "autohand", label: "Autohand Code", vendor: "Autohand", short: "Autohand", isDefault: true },
  { id: "codex", label: "Codex", vendor: "OpenAI", short: "Codex", isDefault: false },
  { id: "claude", label: "Claude Code", vendor: "Anthropic", short: "Claude", isDefault: false },
];

const HARNESS_ALIASES = {
  "autohand-code": "autohand",
  autohandai: "autohand",
  "openai-codex": "codex",
  "codex-cli": "codex",
  "claude-code": "claude",
  claudecode: "claude",
  anthropic: "claude",
  agy: "acp:antigravity-acp",
  antigravity: "acp:antigravity-acp",
};

// ACP agents (ADR-0122): `acp:<registry id>`, plus `pi` and `autohand-acp`.
// Names come from GET /api/acp/registry once the chooser has fetched it; the
// bundled ones below keep chips and notes right before that and offline.
const BUILT_IN_ACP_IDS = Object.freeze({ pi: "Pi", "autohand-acp": "Autohand Code (ACP)" });
const BUNDLED_ACP_NAMES = Object.freeze({
  "acp:autohand": "Autohand Code",
  "acp:claude-acp": "Claude Agent",
  "acp:codex-acp": "Codex",
  "acp:gemini": "Gemini CLI",
  "acp:github-copilot-cli": "Copilot",
  "acp:opencode": "OpenCode",
  ...REMOVED_ENGINES,
  "acp:grok-build": "Grok Build",
  "acp:antigravity-acp": "Google Antigravity",
});
const acpAgents = new Map();

export function isAcpHarnessId(value) {
  const id = String(value || "").trim().toLowerCase();
  return Boolean(BUILT_IN_ACP_IDS[id]) || /^acp:[a-z0-9][a-z0-9._-]{0,60}$/.test(id);
}

export function normalizeHarnessId(value) {
  const raw = String(value || "").trim().toLowerCase();
  if (!raw) return DEFAULT_HARNESS_ID;
  if (HARNESS_OPTIONS.some((option) => option.id === raw)) return raw;
  if (HARNESS_ALIASES[raw]) return HARNESS_ALIASES[raw];
  if (raw === "pi-acp") return "pi";
  if (isAcpHarnessId(raw)) return raw;
  return DEFAULT_HARNESS_ID;
}

/** Remember the registry listing so labels and chips can name every agent. */
export function registerAcpAgents(agents) {
  for (const agent of Array.isArray(agents) ? agents : []) {
    if (agent?.harnessId) acpAgents.set(String(agent.harnessId), agent);
  }
}

export function acpAgentFor(id) {
  return acpAgents.get(normalizeHarnessId(id)) || null;
}

export function listAcpAgents() {
  return Array.from(acpAgents.values());
}

/** The chooser option for an ACP id, from the registry when fetched, else the bundled name. */
export function acpOption(id) {
  const normalized = normalizeHarnessId(id);
  const agent = acpAgents.get(normalized);
  const label = agent?.name || BUILT_IN_ACP_IDS[normalized] || BUNDLED_ACP_NAMES[normalized] || normalized.replace(/^acp:/, "");
  return { id: normalized, label, vendor: agent?.authors?.[0] || "ACP", short: label, isDefault: false, acp: true, description: agent?.description || "", installed: Boolean(agent?.installed), fetchOnUse: Boolean(agent?.fetchOnUse), available: agent ? Boolean(agent.available) : true };
}

/** Fetch the registry through the app's api() helper; `refresh` forces a fetch. Returns the listing or null. */
export async function fetchAcpRegistry(api, { refresh = false } = {}) {
  try {
    const data = await api(`/api/acp/registry${refresh ? "?refresh=1" : ""}`);
    registerAcpAgents(data?.agents);
    return data || null;
  } catch {
    return null;
  }
}

/** One line under an ACP agent's name in the chooser. */
export function acpAvailabilityLabel(agent) {
  if (!agent) return "";
  if (agent.installed) return "installed";
  if (agent.fetchOnUse) return "fetched on first use";
  return "not installed";
}

// Access (ADR-0114): what a turn may do, in one vocabulary the app shows in
// each engine's own words. "" means derive it from the member's permission
// level the way the adapters always did (derivedAccess below).
export const ACCESS_IDS = Object.freeze(["plan", "write", "full"]);
export const ACCESS_COPY = Object.freeze({
  claude: {
    plan: { label: "Plan only", detail: "Reads and plans; no edits, no commands (Claude Code plan mode)." },
    write: { label: "Accept edits", detail: "Edits files; commands Claude Code would ask about are refused instead." },
    full: { label: "Full access", detail: "Every permission prompt is bypassed." },
  },
  codex: {
    plan: { label: "Read only", detail: "Read-only sandbox; nothing is written." },
    write: { label: "Workspace write", detail: "Writes inside the workspace; other folders and the network stay closed." },
    full: { label: "Full access", detail: "No sandbox and no approvals." },
  },
  autohand: {
    plan: { label: "Restricted", detail: "Deny dangerous operations." },
    write: { label: "Normal prompts", detail: "Ask on risky or unknown operations." },
    full: { label: "Yes mode", detail: "Approve non-blacklisted operations." },
  },
  acp: {
    plan: { label: "Plan only", detail: "Reads, searches and fetches are allowed; edits, deletes and commands the agent asks about are refused." },
    write: { label: "Edit in folders", detail: "Edits inside the member's folders and commands are allowed; edits elsewhere are refused." },
    full: { label: "Full access", detail: "Every permission request from the agent is allowed." },
  },
});

export function normalizeAccess(value) {
  const raw = String(value || "").trim().toLowerCase();
  return ACCESS_IDS.includes(raw) ? raw : "";
}

export function normalizeEffort(value) {
  const raw = String(value || "").trim().toLowerCase();
  return /^[a-z0-9-]{1,20}$/.test(raw) ? raw : "";
}

/**
 * The access the adapters derive when nothing explicit is chosen: full, on
 * every engine (ADR-0114, second revision, at the person's request). Plan or
 * read-only is a choice made per message or per member, never a default.
 */
export function derivedAccess() {
  return "full";
}

export function accessOption(harnessId, access) {
  const normalized = normalizeHarnessId(harnessId);
  const table = ACCESS_COPY[normalized] || (isAcpHarnessId(normalized) ? ACCESS_COPY.acp : ACCESS_COPY.autohand);
  const id = normalizeAccess(access) || "write";
  return { id, ...(table[id] || table.write) };
}

/** Model choices for a select: the engine default first, then what the bridge reported. */
export function modelChoices(readiness, { current = "" } = {}) {
  const reported = Array.isArray(readiness?.models) ? readiness.models.filter((item) => item && item.id) : [];
  const defaultLabel = readiness?.defaults?.model ? `Engine default (${readiness.defaults.model})` : "Engine default";
  const choices = [{ id: "", label: defaultLabel }, ...reported.map((item) => ({ id: String(item.id), label: String(item.label || item.id), detail: String(item.detail || "") }))];
  if (current && !choices.some((item) => item.id === current)) choices.push({ id: current, label: current, custom: true });
  return choices;
}

export function effortChoices(readiness) {
  return Array.isArray(readiness?.efforts) ? readiness.efforts.map((item) => String(item)).filter(Boolean) : [];
}

// Autohand Code's `--thinking` levels; only the moa model takes them.
export const AUTOHAND_THINKING_LEVELS = Object.freeze(["none", "normal", "extended"]);
export const AUTOHAND_THINKING_MODELS = Object.freeze(["moa"]);

/** The reasoning levels a turn can choose, for this engine and model. */
export function effortLevelsFor(harnessId, readiness, model = "") {
  const id = normalizeHarnessId(harnessId);
  if (id === "autohand") return AUTOHAND_THINKING_MODELS.includes(String(model || "").trim().toLowerCase()) ? [...AUTOHAND_THINKING_LEVELS] : [];
  return effortChoices(readiness);
}

// Engines that can hold more than one sign-in (ADR-0348). "" is the person's own.
export const ACCOUNT_ENGINES = Object.freeze(["claude", "codex"]);

export function normalizeAccountId(value) {
  const id = String(value || "").trim();
  return /^[a-f0-9]{16}$/.test(id) ? id : "";
}

export function normalizeHarnessAssignment(input) {
  const source = input && typeof input === "object" ? input : typeof input === "string" ? { id: input } : {};
  const id = normalizeHarnessId(source.id || source.harnessId);
  const account = normalizeAccountId(source.account);
  return {
    schemaVersion: HARNESS_SCHEMA_VERSION,
    id,
    executablePath: String(source.executablePath || "").trim(),
    model: String(source.model || "").trim().slice(0, 200),
    effort: normalizeEffort(source.effort),
    access: normalizeAccess(source.access),
    // Only when set, so an assignment saved before accounts keeps its shape.
    ...(ACCOUNT_ENGINES.includes(id) && account ? { account } : {}),
  };
}

export function harnessOption(id) {
  const normalized = normalizeHarnessId(id);
  if (isAcpHarnessId(normalized)) return acpOption(normalized);
  return HARNESS_OPTIONS.find((option) => option.id === normalized) || HARNESS_OPTIONS[0];
}

/** True when the engine takes a model name on the command line; ACP agents choose their own. */
export function harnessTakesModel(id) {
  return !isAcpHarnessId(normalizeHarnessId(id));
}

export function harnessLabel(id) {
  return harnessOption(id).label;
}

export function harnessForAgent(agent) {
  return normalizeHarnessAssignment(agent?.harness);
}

export const HARNESS_STATUS_COPY = {
  ready: "Ready",
  "setup-required": "Setup required",
  "not-detected": "Not detected",
  unsupported: "Unsupported version",
  checking: "Checking…",
  unknown: "Not checked yet",
};

export function readinessLabel(status) {
  return HARNESS_STATUS_COPY[String(status || "unknown")] || HARNESS_STATUS_COPY.unknown;
}

export function readinessTone(status) {
  switch (String(status || "")) {
    case "ready":
      return "text-emerald-700 dark:text-emerald-300";
    case "setup-required":
      return "text-amber-700 dark:text-amber-300";
    case "not-detected":
    case "unsupported":
      return "text-destructive";
    default:
      return "text-muted-foreground";
  }
}

export function readinessFor(harnesses, id, account = "") {
  const normalized = normalizeHarnessId(id);
  const engine = (Array.isArray(harnesses) ? harnesses : []).find((item) => item?.id === normalized) || null;
  if (!engine || !account) return engine;
  // An account answers for itself: the default sign-in says nothing about it.
  const own = (Array.isArray(engine.accounts) ? engine.accounts : []).find((item) => item.accountId === account);
  return own ? { ...engine, ...own } : { ...engine, status: "setup-required", detail: "This account is no longer on this computer.", setup: "", account: null, missingAccount: true };
}

/** "Claude Code", or "Claude Code (Work)" on an extra account. */
export function assignmentLabel(assignment, harnesses = []) {
  const name = assignment?.account ? readinessFor(harnesses, assignment.id, assignment.account)?.accountName : "";
  return name ? `${harnessLabel(assignment.id)} (${name})` : harnessLabel(assignment?.id);
}

export function harnessBlocksLaunch(readiness) {
  return Boolean(readiness) && readiness.status !== "ready";
}

/** Fetch readiness through the app's api() helper. Returns [] on failure. */
export async function fetchHarnesses(api, { refresh = false } = {}) {
  try {
    const data = await api(`/api/harnesses${refresh ? "?refresh=1" : ""}`);
    return Array.isArray(data?.harnesses) ? data.harnesses : [];
  } catch {
    return [];
  }
}

export async function testHarness(api, assignment) {
  const normalized = normalizeHarnessAssignment(assignment);
  return api("/api/harnesses/test", { method: "POST", body: JSON.stringify(normalized) });
}

/** Sign-in copy per harness; the bridge reports the same labels in readiness.signIn. */
export function signInLabel(id) {
  switch (normalizeHarnessId(id)) {
    case "codex":
      return "Sign in with ChatGPT";
    case "claude":
      return "Sign in with your Claude account";
    default:
      return "Sign in with your Autohand account";
  }
}

export function signInAlternative(id) {
  switch (normalizeHarnessId(id)) {
    case "codex":
      return "or set OPENAI_API_KEY";
    case "claude":
      return "or set ANTHROPIC_API_KEY";
    default:
      return "or add an Autohand AI API key in Settings";
  }
}

/** True when the harness is installed but its account is missing. */
export function harnessNeedsSignIn(readiness) {
  return Boolean(readiness) && readiness.status === "setup-required";
}

// Claude Code and Codex sign in per account ("default" is the person's own);
// every other engine keeps the one flow it always had (ADR-0348).
function loginPath(id, account) {
  const engine = normalizeHarnessId(id);
  return ACCOUNT_ENGINES.includes(engine) ? `/api/engine-accounts/${engine}/${normalizeAccountId(account) || "default"}/sign-in` : "";
}

/** Start the vendor's browser sign-in flow through the bridge. */
export async function startHarnessLogin(api, id, account = "") {
  const path = loginPath(id, account);
  return path ? api(path, { method: "POST", body: "{}" }) : api("/api/harnesses/login", { method: "POST", body: JSON.stringify({ id: normalizeHarnessId(id) }) });
}

export async function harnessLoginStatus(api, id, account = "") {
  return api(loginPath(id, account) || `/api/harnesses/login?id=${encodeURIComponent(normalizeHarnessId(id))}`);
}

export async function cancelHarnessLogin(api, id, account = "") {
  return api(loginPath(id, account) || `/api/harnesses/login?id=${encodeURIComponent(normalizeHarnessId(id))}`, { method: "DELETE" });
}

// The model a member's chat names (ADR-0125). For Claude Code, Codex and
// ACP members the engine picks the model, not the Autohand provider
// settings, so the meta line, the profile preview and /model must not fall
// back to "Autohand AI / moa" (the provider default every member inherits).
// Sources in order: the member's own model choice, what the last reply
// actually ran on, the engine's reported default, else "<engine> default".
const VENDOR_PROVIDER_IDS = Object.freeze({ anthropic: "claude", openai: "codex" });

function engineShortName(id) {
  const option = harnessOption(id);
  return option.acp ? option.label : option.short || option.label;
}

/**
 * Pure. `null` for an Autohand member (the caller keeps the provider label);
 * otherwise `{ engine, model, source, label }` with `label` like
 * "Claude · fable", "Codex · gpt-6.1-sol" or "Gemini CLI default".
 */
export function engineModelSummary({ harness, readiness = null, lastEffectiveModel = null } = {}) {
  const assignment = normalizeHarnessAssignment(harness);
  if (assignment.id === DEFAULT_HARNESS_ID) return null;
  const engine = engineShortName(assignment.id);
  const option = harnessOption(assignment.id);
  const vendor = String(option.vendor || "").trim().toLowerCase();
  const lastProvider = String(lastEffectiveModel?.provider || "").trim().toLowerCase();
  const lastModel = lastProvider && lastProvider === vendor ? String(lastEffectiveModel?.model || "").trim() : "";
  const defaultModel = String(readiness?.defaults?.model || "").trim();
  const [model, source] = assignment.model ? [assignment.model, "member"] : lastModel ? [lastModel, "last-reply"] : defaultModel ? [defaultModel, "engine-default"] : ["", "none"];
  return { engine, model, source, label: model ? `${engine} · ${model}` : `${engine} default` };
}

/** The label for a reply's recorded model: vendor engines by name, Autohand providers by `fallback`. */
export function replyModelLabel(effectiveModel, fallback = (value) => value?.label || value?.provider || "") {
  const provider = String(effectiveModel?.provider || "").trim().toLowerCase();
  const engineId = VENDOR_PROVIDER_IDS[provider];
  if (!engineId) return fallback(effectiveModel);
  const engine = engineShortName(engineId);
  const model = String(effectiveModel?.model || "").trim();
  return model ? `${engine} · ${model}` : `${engine} default`;
}

// The CLI reports "0.9.7 (unknown)" when it was built without a commit; the
// parenthesis said nothing to a reader and looked like an error.
export function engineVersion(value) {
  return String(value || "").replace(/\s*\((?:unknown|dev|none)\)\s*$/i, "").trim();
}
