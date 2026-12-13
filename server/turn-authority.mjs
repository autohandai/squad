// What a turn may run with (ADR-0303). A request describes the member it wants
// to run, and until now the bridge believed it: a process of a restricted
// member could POST /api/chat describing itself unrestricted, on another
// engine, in another folder, with connectors and the vault, and run so.
//
// Now the bridge's own record of the member decides: its permissions for the
// folder the turn works in, its engine, fallbacks, model assignment, skills,
// folders and launch policy. A request may only narrow them (an unsaved
// change in the window that is stricter applies at once; one that is wider
// waits for its save), and may not name a folder the member doesn't have.
//
// Pure: server.mjs passes the record, the request and the folders it allows.
import { DEFAULT_BUILT_IN_TOOL_POLICIES } from '../src/lib/permission-policy.js';
import { permissionsIn } from '../src/lib/model-security.js';

const object = value => (value && typeof value === 'object' && !Array.isArray(value) ? value : null);
const key = path => String(path || '').replace(/\/+$/, '');
const ranked = order => Object.fromEntries(order.map((value, index) => [value, index]));
const MODE = ranked(['restricted', 'interactive', 'unrestricted']);
const TOOL = ranked(['block', 'ask', 'allow']);
const POLICY = ranked(['restricted', 'ask', 'yes']);
const ACCESS = ranked(['plan', 'write', 'full']);

/** The narrower of two values on a scale; anything off the scale keeps `cap`. */
function lower(scale, cap, asked) {
  if (!(asked in scale) || !(cap in scale)) return cap;
  return scale[asked] < scale[cap] ? asked : cap;
}

/** Tool rules: the record's, each lowered by the request; a tool the record doesn't allow stays out. */
function narrowRules(cap, asked, fallback = {}) {
  const result = { ...cap };
  for (const [tool, mode] of Object.entries(asked || {})) {
    const base = cap[tool] ?? fallback[tool];
    if (base === undefined) { if (mode === 'block') result[tool] = 'block'; continue; }
    result[tool] = lower(TOOL, base, mode);
  }
  return result;
}

/**
 * The record's permissions in `workspace`, lowered by what the request says.
 * Model Security and the per-folder rules are always the record's.
 */
export function narrowPermissions(record, workspace, asked) {
  const saved = object(record?.permissions) || {};
  const cap = { ...permissionsIn(record, workspace) };
  delete cap.workspaceOverrides;
  const result = { ...cap, ...(saved.workspaceOverrides ? { workspaceOverrides: saved.workspaceOverrides } : {}) };
  const request = object(asked);
  if (!request) return result;
  result.permissionMode = lower(MODE, cap.permissionMode ?? 'interactive', request.permissionMode);
  const rulesOn = cap.builtInToolPolicyEnabled !== false;
  if (!rulesOn && request.builtInToolPolicyEnabled !== false && object(request.builtInPolicies)) {
    // Rules off allows every tool; the request turning them on only narrows.
    result.builtInToolPolicyEnabled = true;
    result.builtInPolicies = { ...request.builtInPolicies };
  } else if (rulesOn) {
    result.builtInPolicies = narrowRules(object(cap.builtInPolicies) || {}, object(request.builtInPolicies), DEFAULT_BUILT_IN_TOOL_POLICIES);
  }
  result.modes = narrowRules(object(cap.modes) || {}, object(request.modes));
  if (request.fileGuardEnabled === true || cap.fileGuardEnabled !== false) {
    result.fileGuardEnabled = true;
    const paths = [...(cap.fileGuardEnabled === false ? [] : cap.sensitivePaths || []), ...(Array.isArray(request.sensitivePaths) ? request.sensitivePaths : [])];
    result.sensitivePaths = [...new Set(paths.map(String).filter(Boolean))];
  }
  for (const field of ['allPathsAllowed', 'allUrlsAllowed']) result[field] = cap[field] === true && request[field] !== false;
  return result;
}

/**
 * The saved engine, its executable and access. The request's model and effort
 * for that same engine still apply, as a message's own model does: choosing
 * among an engine's models is not a permission, and Model Security holds them
 * where the person asked for that (ADR-0301).
 */
function harnessFor(saved, asked) {
  const engine = object(saved), request = object(asked);
  if (!engine) return undefined;
  const result = structuredClone(engine);
  if (request && String(request.id || '') === String(engine.id || '')) for (const field of ['model', 'effort']) if (typeof request[field] === 'string') result[field] = request[field];
  return result;
}

/** Keys a request body may not set: the bridge's own bookkeeping for a turn. */
export function withoutInternalFields(body) {
  const value = object(body);
  if (!value) return body;
  return Object.fromEntries(Object.entries(value).filter(([name]) => !name.startsWith('_')));
}

/**
 * The turn the record allows. `allowedFolders` are the folders this turn may
 * work in (the member's, a channel's it belongs to, Squad's default);
 * `anyFolder` lets a turn another computer sends through a token this one
 * minted pick its own, as the token already lets it save the member.
 * `same(a, b)` compares two folders after the bridge's own path rules.
 * Throws 409 with a sentence when the folder is outside them.
 */
export function narrowTurn(payload, record, { allowedFolders = [], channelProjects = [], anyFolder = false, same = (a, b) => key(a) === key(b) } = {}) {
  const asked = object(payload.agent) || {};
  const workspace = String(payload.workspace || record.workspace || '');
  // A member saved without any folder (made through the API) is not scoped to one.
  const scoped = Boolean(record.workspace) || (Array.isArray(record.projects) && record.projects.length > 0);
  if (!anyFolder && scoped && workspace && !allowedFolders.some(folder => folder && same(folder, workspace))) {
    const name = record.name || 'This member';
    throw Object.assign(new Error(`${name} doesn't work in ${key(workspace).split('/').pop() || workspace}. Add the folder to ${name} in Squad, then send again.`), { status: 409, code: 'outside_member_folders' });
  }
  const recordSkills = Array.isArray(record.skills) ? record.skills : [];
  const skills = Array.isArray(asked.skills) ? recordSkills.filter(skill => asked.skills.includes(skill)) : recordSkills;
  const savedPolicy = String(record.launch?.policy || 'yes');
  const savedAccess = String(record.harness?.access || 'full');
  const agent = {
    ...asked,
    permissions: narrowPermissions(record, workspace, asked.permissions),
    harness: harnessFor(record.harness, asked.harness),
    modelRouting: record.modelRouting ? structuredClone(record.modelRouting) : undefined,
    modelAssignment: record.modelAssignment ? structuredClone(record.modelAssignment) : undefined,
    workspace: record.workspace,
    projects: [...structuredClone(Array.isArray(record.projects) ? record.projects : []), ...channelProjects.filter(project => !(record.projects || []).some(own => same(own?.path || own, project.path)))],
    skills,
    launch: { ...(object(asked.launch) || {}), policy: lower(POLICY, savedPolicy, asked.launch?.policy) },
  };
  for (const field of ['harness', 'modelRouting', 'modelAssignment']) if (agent[field] === undefined) delete agent[field];
  return {
    ...payload,
    agent,
    policy: payload.policy === undefined ? savedPolicy : lower(POLICY, savedPolicy, String(payload.policy)),
    ...(payload.access ? { access: lower(ACCESS, savedAccess, String(payload.access)) } : {}),
  };
}
