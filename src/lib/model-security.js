// Model Security, one rule for every path (ADR-0299, "Model Security").
//
// The panel promises: "Holds this member to one provider, model, thinking
// level and tool behaviour, for runs that must not change model." Every
// provider it offers is an Autohand Code one, so it can only hold a member
// that runs on Autohand Code, and it only holds if the engine, model, effort
// and fallbacks stay put. Permissions are saved per work folder
// (`workspaceOverrides`), so a folder's own copy wins over the base.
//
// Pure: the bridge (saves and turns) and the window (what it shows) read the
// same answer here.
import { normalizeHarnessAssignment, normalizeHarnessId } from './harness.js';

const key = path => String(path || '').replace(/\/+$/, '');
const object = value => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
export const MODEL_SECURITY_CODE = 'model_security';

function held(permissions, workspace) {
  if (permissions?.modelSecurityEnabled !== true) return null;
  const rule = object(permissions.modelSecurity);
  return {
    provider: String(rule.provider || 'autohandai').trim(),
    // Blank holds the provider's own default model.
    model: String(rule.model ?? 'auto').trim(),
    effort: ['none', 'normal', 'extended'].includes(rule.thinkingLevel) ? rule.thinkingLevel : 'normal',
    hidePicker: rule.lockModelSelector === true,
    workspace,
  };
}

const onAutohand = agent => normalizeHarnessId(agent?.harness?.id) === 'autohand';
export function permissionsIn(agent, workspace) {
  const base = object(agent?.permissions);
  const override = object(base.workspaceOverrides)[key(workspace)];
  return override ? { ...base, ...override } : base;
}

/** Whether the person set this folder's own permissions. */
const saidIn = (agent, workspace) => object(agent?.permissions?.workspaceOverrides)[key(workspace)]?.modelSecurityEnabled !== undefined;

/**
 * What Model Security holds a turn in this folder to, or null. A folder with no
 * permissions of its own follows the member's hold: work aimed at another
 * folder (an automation, a moved member) must not be a way out of it.
 */
export function modelSecurityFor(agent, workspace = agent?.workspace) {
  if (!onAutohand(agent)) return null;
  return held(permissionsIn(agent, workspace), key(workspace)) || (saidIn(agent, workspace) ? null : memberModelSecurity(agent));
}

/** Where a member that is held somewhere is not: the folder's own permissions say so. */
export function modelSecurityEndsIn(agent, workspace) {
  const rule = memberModelSecurity(agent);
  return rule && !modelSecurityFor(agent, workspace) ? rule : null;
}

/** Removing this folder would end the member's hold. */
export function modelSecurityEndsWithout(agent, workspace) {
  const rule = memberModelSecurity(agent);
  if (!rule) return null;
  const projects = (agent.projects || []).filter(item => key(item?.path || item) !== key(workspace));
  const primary = key(agent.workspace) === key(workspace) ? projects[0]?.path || '' : agent.workspace;
  return memberModelSecurity({ ...agent, workspace: primary, projects }) ? null : rule;
}

/** "Model Security holds Eva in web-app, not in docs." */
export function modelSecurityElsewhere(agent, workspace) {
  const rule = modelSecurityEndsIn(agent, workspace);
  return rule ? `Model Security holds ${agent?.name || 'this member'}${rule.workspace ? ` in ${folderName(rule.workspace)}` : ''}, not in ${folderName(workspace)}. Here the chosen engine, model and fallbacks apply.` : '';
}

/**
 * What holds the member's own settings. Engine, model, effort and fallbacks
 * are one choice per member, so a hold in any of its folders holds them; its
 * own folder is named first. Folders the member no longer has don't count:
 * nothing in Permissions could turn those off.
 */
export function memberModelSecurity(agent) {
  if (!onAutohand(agent)) return null;
  const own = key(agent?.workspace);
  const folders = [...new Set([own, ...(Array.isArray(agent?.projects) ? agent.projects : []).map(item => key(item?.path || item))])].filter((path, index) => index === 0 || path);
  for (const folder of folders) {
    const found = held(permissionsIn(agent, folder), folder);
    if (found) return found;
  }
  return null;
}

const providerName = id => ({ autohandai: 'Autohand AI', openrouter: 'OpenRouter', openai: 'OpenAI', llmgateway: 'LLM Gateway', ollama: 'Ollama', bedrock: 'Bedrock', deepseek: 'DeepSeek', zai: 'Z.ai', nvidia: 'NVIDIA', cerebras: 'Cerebras' }[id] || id);
const folderName = path => key(path).split('/').pop();

/** "Autohand AI, fixture-moa" */
export function heldLabel(rule) {
  return rule ? `${providerName(rule.provider)}, ${rule.model || 'its default model'}` : '';
}

const WAY_OUT = 'Change it or turn it off in Permissions › Model Security.';
const holds = (agent, rule) => `Model Security holds ${agent?.name || 'this member'} to ${heldLabel(rule)}${rule.workspace && rule.workspace !== key(agent?.workspace) ? ` in ${folderName(rule.workspace)}` : ''}`;

/** One sentence for the window and for every refusal. */
export function modelSecuritySentence(agent, rule = memberModelSecurity(agent)) {
  return rule ? `${holds(agent, rule)}. ${WAY_OUT}` : '';
}

/** Why a held turn failed: the engine's own reason, then the hold and the way out. */
export function modelSecurityFailure(payload, reason) {
  const rule = modelSecurityFor(payload?.agent, payload?.workspace || payload?.agent?.workspace);
  const text = String(reason || 'The engine did not answer.').trim();
  if (!rule || text.includes(WAY_OUT)) return text;
  return `${/[.!?…]$/.test(text) ? text : `${text}.`} ${holds(payload.agent, rule)}, so no other engine or model answered. ${WAY_OUT}`;
}

const routeOf = row => { const { id, model, effort } = normalizeHarnessAssignment(row?.harness || row); return [id, model, effort, row?.provider || '']; };
const fallbacksOf = agent => JSON.stringify((Array.isArray(agent?.modelRouting?.fallbacks) ? agent.modelRouting.fallbacks : []).map(routeOf));
const engineOf = agent => JSON.stringify(routeOf({ harness: agent?.harness || { id: 'autohand' } }).slice(0, 3));
const assignmentOf = agent => (agent?.modelAssignment?.mode === 'override' ? `${agent.modelAssignment.provider}/${String(agent.modelAssignment.model || '').trim()}` : 'inherit');

/**
 * The save rule. `changed` names the fields this save means to change (null:
 * a whole-member save, all of them). Returns `{ refusal, agent }`: a sentence
 * when the save would change the engine, model, effort or fallbacks of a
 * member Model Security keeps holding, else the member to store, whose
 * unrelated runtime fields stay as saved. Turning Model Security off, or
 * changing what it holds to, is always allowed, alone or with other edits,
 * when the person saves it (`person`: the member's own settings in a Squad
 * window). Anything else, such as an MCP tool, keeps what is saved, and may not
 * take away the folder that holds the member.
 */
export function applyModelSecurityToSave(previous, next, changed = null, { person = false } = {}) {
  const before = memberModelSecurity(previous);
  if (!before) {
    // Turning it on: the window sends the model now in effect. The member's
    // own choice stays saved for when it is off again.
    const on = memberModelSecurity(next);
    if (!on || assignmentOf(next) !== `${on.provider}/${on.model}` || previous.modelAssignment === undefined) return { refusal: '', agent: next };
    return { refusal: '', agent: { ...next, modelAssignment: previous.modelAssignment } };
  }
  next = { ...next, permissions: keepModelSecurity(previous.permissions, next.permissions, { force: !person }) };
  if (!person) {
    // A folder a tool gives permissions to keeps the hold it had.
    const known = object(previous.permissions?.workspaceOverrides), rule = object(permissionsIn(previous, before.workspace).modelSecurity);
    const overrides = object(next.permissions.workspaceOverrides);
    for (const folder of Object.keys(overrides)) if (!known[folder]) overrides[folder] = { ...overrides[folder], modelSecurityEnabled: true, modelSecurity: rule };
  }
  // The hold after this save, asked of the engine it holds now: moving to
  // another engine must not count as turning the hold off.
  const kept = { ...next, harness: previous.harness };
  const after = memberModelSecurity(kept);
  // Nor may anyone else move it to a folder that holds it to something else.
  const same = rule => (rule ? `${rule.provider}/${rule.model}/${rule.effort}` : '');
  if (!person && same(modelSecurityFor(previous, previous.workspace)) !== same(modelSecurityFor(kept, kept.workspace))) return { refusal: modelSecuritySentence(previous, before), agent: previous };
  if (!after) return person ? { refusal: '', agent: next } : { refusal: modelSecuritySentence(previous, before), agent: previous };
  const means = field => changed === null || changed.includes(field);
  // A window sends the model in effect, not the member's own choice.
  const effective = [before, after].map(rule => `${rule.provider}/${rule.model}`);
  if ((means('harness') && engineOf(next) !== engineOf(previous))
    || (means('modelRouting') && fallbacksOf(next) !== fallbacksOf(previous))
    || (means('modelAssignment') && ![assignmentOf(previous), ...effective].includes(assignmentOf(next)))) {
    return { refusal: modelSecuritySentence(previous, before), agent: previous };
  }
  const agent = { ...next };
  for (const field of ['harness', 'modelRouting', 'modelAssignment']) {
    if (field === 'harness' && means(field)) continue; // access or a pinned path may change; engine, model and effort were compared
    if (field === 'modelRouting' && means(field)) continue; // allowAgentChanges may change
    if (previous[field] === undefined) delete agent[field];
    else agent[field] = previous[field];
  }
  return { refusal: '', agent };
}

/** Leaving Model Security out of a save is not turning it off. `force` keeps it whatever the save says. */
export function keepModelSecurity(previous, next, { force = false } = {}) {
  const was = object(previous), now = object(next);
  const result = { ...now };
  if ((force || now.modelSecurityEnabled === undefined) && was.modelSecurityEnabled !== undefined) Object.assign(result, { modelSecurityEnabled: was.modelSecurityEnabled, modelSecurity: was.modelSecurity });
  const overrides = { ...object(now.workspaceOverrides) };
  for (const [folder, saved] of Object.entries(object(was.workspaceOverrides))) {
    if (saved?.modelSecurityEnabled === undefined) continue;
    if (!overrides[folder]) overrides[folder] = saved;
    else if (force || overrides[folder].modelSecurityEnabled === undefined) overrides[folder] = { ...overrides[folder], modelSecurityEnabled: saved.modelSecurityEnabled, modelSecurity: saved.modelSecurity };
  }
  if (Object.keys(overrides).length) result.workspaceOverrides = overrides;
  return result;
}

/**
 * The turn rule. `saved` is this computer's own record of the member: a
 * request cannot talk its way out of a hold by describing the member
 * differently. The request's own model and effort never apply.
 */
export function applyModelSecurityToTurn(payload, saved) {
  const workspace = payload.workspace || payload.agent?.workspace || saved?.workspace || '';
  const byRecord = saved ? modelSecurityFor(saved, workspace) : null;
  const rule = byRecord || modelSecurityFor(payload.agent, workspace);
  if (!rule) return payload;
  let agent = payload.agent;
  if (byRecord) {
    agent = { ...agent, harness: saved.harness || { id: 'autohand' } };
    if (JSON.stringify(modelSecurityFor(agent, workspace)) !== JSON.stringify(byRecord)) agent = { ...agent, permissions: { ...object(agent.permissions), ...securityOf(saved, workspace), workspaceOverrides: { ...object(agent.permissions?.workspaceOverrides), ...(saved.permissions?.workspaceOverrides?.[key(workspace)] ? { [key(workspace)]: saved.permissions.workspaceOverrides[key(workspace)] } : {}) } } };
  }
  return { ...payload, agent, model: '', effort: rule.effort };
}
function securityOf(agent, workspace) {
  const { modelSecurityEnabled, modelSecurity } = permissionsIn(agent, workspace);
  return { modelSecurityEnabled, modelSecurity };
}
