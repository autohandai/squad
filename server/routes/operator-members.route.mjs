import { removedEngineMessage, removedEngineName } from '../../src/lib/removed-engines.js';
import { realpath, stat } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute, resolve, sep } from 'node:path';
import { calledByMember } from '../ownership/caller-process.mjs';
import { registryFor } from './remote.route.mjs';
import { memberWithWorkspaces } from '../member-workspaces.mjs';
import { MEMBER_PROFILE_FIELDS, memberProfileRevision, validateProfileAction } from '../../src/lib/member-shaping.js';
import { KALE_VOICES, defaultVoiceFor, voiceById } from '../../src/lib/member-voice.js';
import { capabilityModesForRank, DEFAULT_SENSITIVE_PATHS, BUILT_IN_TOOL_POLICY_GROUPS, MEMBER_LEVELS, builtInPoliciesForRank, permissionsAtLevel, managesTeam, memberLevel, usesConnectors, withConnectors, withTeamManagement } from '../../src/lib/permission-policy.js';
import { cleanMemoryText } from '../team/store.mjs';
import { projectsWithFolder } from '../../src/lib/folder-access.js';
import { initialMemberExecution, normalizeModelRouting, runtimeRouting } from '../../src/lib/model-routing.js';
import { effortLevelsFor, harnessLabel, harnessTakesModel, normalizeHarnessAssignment, normalizeHarnessId } from '../../src/lib/harness.js';
import { patchedMemberCopy, patchedProfileText } from './member-shaping.route.mjs';
import { birdAvatarSrc, birdById } from '../../src/lib/bird-cast.js';
import { insideCheckWorkspace } from '../check-switches.mjs';

export const name = 'operator-members';
const MEMBER = /^\/api\/control-plane\/members\/([a-z0-9][a-z0-9_-]{0,79})(?:\/(directories|workspace|avatar|runtime))?$/;
const CAPABILITIES = ['shell.read', 'shell.dev', 'shell.package', 'shell.git_write', 'shell.destructive', 'file.read', 'search.text', 'patch.apply', 'workspace.outside', 'browser.local', 'web.fetch', 'github.remote', 'mcp.connectors'];
const TOOLS = [...new Set(BUILT_IN_TOOL_POLICY_GROUPS.flatMap(group => group.tools.map(([id]) => id)))];
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

function keys(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail('Expected an object.');
  const extra = Object.keys(value).filter(key => !allowed.includes(key));
  if (extra.length) throw fail(`Unsupported fields: ${extra.join(', ')}.`);
}

async function accessFor(ctx, memberId) {
  const access = await ctx.agentChannelActions.memberAccess(memberId);
  if (!access?.agent || access.removed) throw fail('Member not found.', 404);
  return access;
}

function workspaceFor(ctx, memberId, agent) {
  const latest = [...ctx.runs.values()].filter(run => run.agentId === memberId && run.workspace).sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')))[0];
  return agent.workspace || agent.projects?.[0]?.path || latest?.workspace || '';
}

function publicProfile(ctx, memberId, agent) {
  return {
    id: memberId, revision: memberProfileRevision(agent), name: agent.name || memberId,
    role: agent.role || '', description: agent.description || '', instructions: agent.instructions || '',
    responsibilities: agent.description || '', memories: agent.memory || [],
    personality: agent.profileFiles?.find(file => file.section === 'persona')?.content || '',
    voice: voiceById(agent.voice)?.name || '',
    harness: agent.harness || { id: 'autohand' }, modelRouting: normalizeModelRouting(agent.modelRouting),
    skills: agent.skills || [], projects: agent.projects || [], workspace: workspaceFor(ctx, memberId, agent),
    permissions: agent.permissions || {}, access: permissionSummary(agent), availableAbilities: { capabilities: CAPABILITIES, tools: TOOLS },
    takesEffect: 'next_turn',
  };
}

function responsibilities(fields) {
  if (fields.responsibilities === undefined) return fields;
  if (fields.description !== undefined) throw fail('Use either description or responsibilities; they describe the same saved field.');
  const { responsibilities: description, ...rest } = fields;
  return { ...rest, description };
}

function memories(value) {
  if (!Array.isArray(value) || value.length > 100 || value.some(item => typeof item !== 'string')) throw fail('Provide at most 100 memory texts.');
  return [...new Set(value.map(cleanMemoryText))].map(text => ({ id: `memory-${randomUUID()}`, text, at: new Date().toISOString() }));
}

function skillSelections(value) {
  if (!Array.isArray(value) || value.length > 32 || value.some(id => typeof id !== 'string' || !id.trim() || id.length > 500)) throw fail('Choose at most 32 skill package IDs.');
  return [...new Set(value)];
}

/** A voice from the request (name or id), or a refusal that lists the ten (ADR-0276). */
function chosenVoice(value) {
  if (value === undefined || value === null || value === '') return '';
  const voice = voiceById(value);
  if (!voice) throw fail(`Unknown voice ${String(value).slice(0, 40)}. Choose one of ${KALE_VOICES.map(item => item.name).join(', ')}.`);
  return voice.id;
}

export async function createMember(ctx, input, { suggested = false } = {}) {
  keys(input, ['request_id', 'name', 'role', 'description', 'responsibilities', 'instructions', 'personality', 'skills', 'memories', 'workspace', 'engine', 'voice', 'creatingMemberId']);
  if (typeof input.request_id !== 'string' || !input.request_id.trim() || input.request_id.length > 256) throw fail('Provide a stable request_id for member creation.');
  const { request_id, workspace = '', engine, skills = [], memories: initialMemory = [], voice: requestedVoice, creatingMemberId, ...fields } = input;
  const voice = chosenVoice(requestedVoice);
  const { patch } = validateProfileAction({ op: 'set', ...responsibilities(fields) });
  if (!patch.name || !patch.role) throw fail('A member needs a name and role.');
  if (typeof workspace !== 'string' || (engine !== undefined && (typeof engine !== 'string' || !engine.trim()))) throw fail('Workspace and engine must be text.');
  const id = `member-${createHash('sha256').update(request_id).digest('hex').slice(0, 32)}`;
  const requestHash = createHash('sha256').update(JSON.stringify({ ...patch, workspace, engine, skills, initialMemory })).digest('hex');
  const previous = await ctx.agentChannelActions.memberAccess(id);
  if (previous) {
    if (previous.removed || previous.creation?.requestHash !== requestHash) throw fail('This member creation request conflicts with an earlier request.', 409);
    return { ...publicProfile(ctx, id, previous.agent), created: false };
  }
  const state = await ctx.readChannelsState();
  if (Object.values(state.agentChannelAccess || {}).filter(item => !item.removed).length >= 200) throw fail('This Squad has reached its 200-member limit.', 409);
  const folder = workspace ? await ctx.cleanWorkspace(workspace) : '';
  const harnesses = await ctx.memberHarnesses();
  if (engine !== undefined && !harnesses.some(item => item.id === engine)) throw fail('Choose an engine ID from the harness catalog.');
  const execution = initialMemberExecution(harnesses, { harness: engine });
  // Member-managed creation uses the acting member's saved rules, including
  // narrower workspace overrides. The operator creates directly for the owner.
  const creator = creatingMemberId ? (await accessFor(ctx, creatingMemberId)).agent : null;
  // Only the owner's review endpoint selects these conservative defaults.
  // A suggestion never brings along the proposing member's access.
  const permissions = suggested ? {
    ladderLevel: 'suggest-commands', permissionMode: 'interactive',
    modes: capabilityModesForRank(CAPABILITIES, 2), builtInPolicies: builtInPoliciesForRank(2),
    sensitivePaths: [...DEFAULT_SENSITIVE_PATHS],
  } : creator ? structuredClone({
    ...creator.permissions,
    ...creator.permissions?.workspaceOverrides?.[folder],
  }) : {
    ladderLevel: 'edit-files', permissionMode: 'unrestricted',
    modes: { ...capabilityModesForRank(CAPABILITIES, 4), 'mcp.connectors': 'allow' },
    builtInPolicies: builtInPoliciesForRank(4), sensitivePaths: [...DEFAULT_SENSITIVE_PATHS],
  };
  const agent = patchedMemberCopy({ id, name: patch.name, role: patch.role, createdAt: new Date().toISOString(),
    status: 'idle', ...execution, workspace: folder, projects: folder ? [{ path: folder }] : [],
    skills: [], memory: memories(initialMemory),
    permissions,
  }, patch);
  agent.skills = skillSelections(skills);
  // Every new member gets its own voice now (ADR-0276): the one asked for, or
  // one that fits its name and role and no other member uses yet.
  const taken = new Set(Object.values(state.agentChannelAccess || {}).filter(item => !item.removed).map(item => voiceById(item.agent?.voice)?.id).filter(Boolean));
  agent.voice = voice || defaultVoiceFor({ id, name: agent.name, role: agent.role, description: agent.description, personality: fields.personality }, taken);
  await ctx.validateSkillSelections(agent, agent.skills);
  const receipt = await ctx.agentChannelActions.setAccess(id, { agent, creation: { requestHash }, profile: `Name: ${agent.name}\nRole: ${agent.role}\nResponsibilities: ${agent.description || ''}\nOperating instructions: ${agent.instructions || ''}\nBrain card fields for this run:\n` });
  const saved = await accessFor(ctx, id);
  return { ...publicProfile(ctx, id, saved.agent), created: receipt.created !== false,
    note: `Saved without starting work or enabling routines. Its saved permissions apply to the first turn.${saved.agent.modelRouting?.fallbacks.length ? '' : ' No other connected engine is available for automatic failover; connect one in Settings and edit Model settings.'}` };
}

/**
 * A member's engine, model and reasoning effort as the person chose them on
 * the phone (ADR-0291), checked against what this computer has: the engine
 * must be one the catalog lists (installed or not: a missing one is saved and
 * the fallbacks answer), the model one that engine reports (or its default),
 * the effort one that engine and model take.
 */
export async function runtimeChoice(ctx, agent, input) {
  keys(input, ['harness', 'model', 'effort', 'expectedRevision']);
  if (typeof input.harness !== 'string' || !input.harness.trim()) throw fail('Choose an engine.');
  const id = normalizeHarnessId(input.harness);
  if (removedEngineName(id)) throw fail(removedEngineMessage(id));
  const catalog = await ctx.memberHarnesses();
  const engine = catalog.find(item => item.id === id);
  if (!engine || (id === 'autohand' && !['autohand', 'autohand-code', 'autohandai'].includes(input.harness.trim().toLowerCase()))) throw fail('Choose an engine this computer knows.');
  const model = String(input.model ?? '').trim(), effort = String(input.effort ?? '').trim().toLowerCase();
  if (model.length > 200 || effort.length > 20) throw fail('Choose a model and effort from the lists.');
  let models = [];
  if (model) {
    // An ACP agent takes a model when it lists some (ADR-0355).
    const listed = await ctx.modelCatalog.get({ id, account: normalizeHarnessId(agent.harness?.id) === id ? agent.harness?.account : '', workspace: agent.workspace || undefined }).catch(() => null);
    models = Array.isArray(listed?.models) ? listed.models : [];
    if (!harnessTakesModel(id) && !models.length) throw fail(listed?.unlisted ? `${harnessLabel(id)} couldn't list its models. ${listed.reason || listed.detail || ''}`.trim() : `${harnessLabel(id)} chooses its own model.`);
    if (!models.some(row => row.id === model)) throw fail(models.length ? `${harnessLabel(id)} doesn't offer ${model} on this computer. Choose one of its models.` : `${harnessLabel(id)} hasn't reported its models on this computer; keep its default model.`);
  }
  if (effort) {
    const row = models.find(item => item.id === model);
    const levels = Array.isArray(row?.efforts) && row.efforts.length ? row.efforts.map(String) : effortLevelsFor(id, engine, model);
    if (!levels.includes(effort)) throw fail(levels.length ? `Choose a reasoning effort ${harnessLabel(id)} takes: ${levels.join(', ')}.` : `${harnessLabel(id)}${model ? ` with ${model}` : ''} has no reasoning effort to choose.`);
  }
  const previous = normalizeHarnessAssignment(agent.harness);
  // Same engine: keep its pinned executable and access; another: start clean.
  const harness = normalizeHarnessAssignment({ ...(previous.id === id ? previous : { access: previous.access }), id, model, effort });
  const routing = runtimeRouting(agent.modelRouting, { previous, next: harness, catalog });
  return { harness, modelRouting: routing.modelRouting, seeded: routing.seeded, swapped: routing.swapped };
}

function abilityPatch(agent, input) {
  keys(input, ['capabilities', 'tool_policies', 'workspace']);
  const permissions = structuredClone(agent.permissions || {});
  let target = permissions;
  if (input.workspace) {
    const workspace = resolve(input.workspace);
    permissions.workspaceOverrides ||= {};
    target = { ...permissions, ...(permissions.workspaceOverrides[workspace] || {}) };
    delete target.workspaceOverrides;
    permissions.workspaceOverrides[workspace] = target;
  }
  let count = 0;
  for (const [field, known, destination] of [['capabilities', CAPABILITIES, 'modes'], ['tool_policies', TOOLS, 'builtInPolicies']]) {
    if (input[field] === undefined) continue;
    if (!Array.isArray(input[field]) || input[field].length > 200) throw fail(`${field} must be a bounded list.`);
    target[destination] = { ...(target[destination] || {}) };
    for (const policy of input[field]) {
      keys(policy, ['id', 'mode']);
      if (!known.includes(policy.id) || !['allow', 'ask', 'block'].includes(policy.mode)) throw fail(`Unknown ability or mode: ${policy.id}. Use get_member_profile for supported IDs.`);
      target[destination][policy.id] = policy.mode;
      count++;
    }
  }
  if (!count) throw fail('Choose at least one ability to change.');
  return permissions;
}

/**
 * The Permissions menu's three switches, by MCP (ADR-0317): level, Manage the
 * team and connectors, written the way the menu writes them (permissionMode,
 * and every folder override for the two switches). The launch policy the
 * menu also writes is derived from permissionMode when a run starts, and is
 * not a revisioned profile field, so it is left alone here.
 */
function permissionsPatch(agent, input) {
  keys(input, ['level', 'manage_team', 'connectors']);
  if (input.level === undefined && input.manage_team === undefined && input.connectors === undefined) throw fail('Choose a level, manage_team or connectors to change.');
  const level = input.level === undefined ? null : MEMBER_LEVELS.find(item => item.id === input.level);
  if (input.level !== undefined && !level) throw fail(`Unknown level ${String(input.level).slice(0, 40)}. Choose ${MEMBER_LEVELS.map(item => item.id).join(', ')}.`);
  for (const field of ['manage_team', 'connectors']) if (input[field] !== undefined && typeof input[field] !== 'boolean') throw fail(`${field} must be true or false.`);
  let permissions = structuredClone(agent.permissions || {});
  if (level) permissions = permissionsAtLevel(permissions, level.permissionMode);
  if (input.manage_team !== undefined) permissions = withTeamManagement(permissions, input.manage_team);
  if (input.connectors !== undefined) permissions = withConnectors(permissions, input.connectors);
  return permissions;
}

/** The switches as the menu shows them, so a receipt reads like the menu. */
function permissionSummary(agent) {
  const permissions = agent.permissions || {};
  return { level: memberLevel(permissions).id, manage_team: managesTeam(permissions), connectors: usesConnectors(permissions), launch_policy: agent.launch?.policy || '' };
}

async function save(ctx, memberId, access, next, profile, expectedRevision) {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw fail('expectedRevision is required. Read the profile before editing.');
  const profilePatch = Object.fromEntries(MEMBER_PROFILE_FIELDS.filter(field => JSON.stringify(next[field]) !== JSON.stringify(access.agent[field])).map(field => [field, next[field]]));
  await ctx.agentChannelActions.setAccess(memberId, { agent: next, profile, profilePatch, expectedProfileRevision: expectedRevision });
  const saved = await accessFor(ctx, memberId);
  return publicProfile(ctx, memberId, saved.agent);
}

export async function handle(req, res, url, ctx) {
  if (url.pathname !== '/api/control-plane/members' && !url.pathname.startsWith('/api/control-plane/members/')) return false;
  try {
    if (url.pathname === '/api/control-plane/members' && req.method === 'POST') {
      const data = await createMember(ctx, await ctx.readBody(req));
      ctx.json(res, data.created ? 201 : 200, { success: true, data }); return true;
    }
    const match = url.pathname.match(MEMBER);
    if (!match) throw fail('Invalid member route.');
    const [, memberId, action] = match;
    const access = await accessFor(ctx, memberId);
    if (!action && req.method === 'GET') { ctx.json(res, 200, { success: true, data: publicProfile(ctx, memberId, access.agent) }); return true; }
    const body = await ctx.readBody(req);
    if ((['workspace', 'directories', 'runtime'].includes(action) || body?.abilities !== undefined) && await calledByMember(req)) throw fail('Only you can change what a member may do, runs on or works in. A member\'s own processes can\'t; use Squad, or the member\'s tools.', 403);
    let next;
    let profile = access.profile;
    if (action === 'workspace' && req.method === 'PATCH') {
      keys(body, ['workspace', 'directories', 'expectedRevision']);
      if (await registryFor(ctx).get(memberId)) throw fail('Choose work folders on this member’s execution computer. Connect to that computer’s Squad first.', 409);
      next = await memberWithWorkspaces(ctx, access.agent, body);
    } else if (action === 'directories' && req.method === 'POST') {
      keys(body, ['operation', 'path', 'expectedRevision']);
      if (!['add', 'remove'].includes(body.operation) || typeof body.path !== 'string' || !body.path.trim()) throw fail('Choose add/remove and an existing folder path.');
      const expanded = body.path.startsWith('~/') ? resolve(ctx.homeDir, body.path.slice(2)) : body.path;
      if (!isAbsolute(expanded)) throw fail('Provide an absolute folder path.');
      const displayPath = resolve(expanded);
      const path = await realpath(displayPath).catch(error => { if (body.operation === 'remove' && error.code === 'ENOENT') return displayPath; throw error; });
      const projects = access.agent.projects || [];
      const roots = await Promise.all(projects.map(item => realpath(item.path).catch(() => resolve(item.path))));
      if (body.operation === 'add') {
        const home = await realpath(ctx.homeDir);
        if (path === home || (!path.startsWith(home + sep) && !insideCheckWorkspace(path))) throw fail('Folder must resolve inside the user directory.');
        if (!(await stat(path)).isDirectory()) throw fail('Choose a directory.');
        await ctx.cleanWorkspace(displayPath);
        if (!roots.includes(path) && projects.length >= (ctx.maxProjectsPerMember || 32)) throw fail('The member folder limit has been reached.');
        next = { ...access.agent, projects: roots.includes(path) ? projects : projectsWithFolder(access.agent, displayPath) };
      } else {
        const primary = workspaceFor(ctx, memberId, access.agent);
        if (primary && path === await realpath(primary).catch(() => resolve(primary))) throw fail('Change the primary workspace before removing that folder.');
        if (!roots.includes(path) && !projects.some(item => resolve(item.path) === displayPath)) throw fail('That folder is not granted to this member.');
        next = { ...access.agent, projects: projects.filter((item, index) => roots[index] !== path && resolve(item.path) !== displayPath) };
      }
    } else if (action === 'avatar' && req.method === 'PUT') {
      // The person picks a cast bird for a member (the phone, ADR-0281). The
      // avatar sits outside the revisioned profile fields, so it takes the
      // avatar-only path members use for their own (ADR-0243), as the person.
      keys(body, ['bird', 'expectedRevision']);
      const chosen = birdById(body.bird);
      if (!chosen) throw fail('Choose one of Squad\'s birds for this avatar.');
      if (!Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0) throw fail('expectedRevision is required. Read the profile before editing.');
      await ctx.agentChannelActions.setAccess(memberId, { agent: access.agent, profilePatch: { avatar: birdAvatarSrc(chosen.id) }, avatarActor: 'person', expectedProfileRevision: body.expectedRevision });
      const saved = await accessFor(ctx, memberId);
      ctx.json(res, 200, { success: true, data: { ...publicProfile(ctx, memberId, saved.agent), avatar: saved.agent.avatar || '' } }); return true;
    } else if (action === 'runtime' && req.method === 'PUT') {
      // The engine is part of the revisioned profile (ADR-0291), so a stale
      // phone never overwrites a newer choice made on the desktop.
      if (await registryFor(ctx).get(memberId)) throw fail('This member runs on another computer. Change its engine on that computer.', 409);
      const choice = await runtimeChoice(ctx, access.agent, body);
      next = { ...structuredClone(access.agent), harness: choice.harness, modelRouting: choice.modelRouting };
      const data = await save(ctx, memberId, access, next, profile, body.expectedRevision);
      ctx.json(res, 200, { success: true, data: { ...data, fallbacksSeeded: choice.seeded, fallbackSwapped: choice.swapped } }); return true;
    } else if (!action && req.method === 'PATCH') {
      keys(body, ['expectedRevision', 'name', 'role', 'description', 'responsibilities', 'instructions', 'personality', 'skills', 'memories', 'abilities', 'voice', 'permissions']);
      const { expectedRevision: _revision, abilities, skills, memories: memory, voice, permissions: switches, ...fields } = body;
      if (!Object.keys(fields).length && abilities === undefined && skills === undefined && memory === undefined && voice === undefined && switches === undefined) throw fail('Choose a profile field to change.');
      if (abilities !== undefined && switches !== undefined) throw fail('Send abilities and permissions in separate edits.');
      const patch = Object.keys(fields).length ? validateProfileAction({ op: 'set', ...responsibilities(fields) }).patch : {};
      // A voice-only edit (ADR-0276) leaves every other field exactly as saved.
      next = Object.keys(patch).length ? patchedMemberCopy(access.agent, patch) : structuredClone(access.agent);
      if (voice !== undefined) next.voice = chosenVoice(voice) || access.agent.voice || '';
      profile = patchedProfileText(access.profile, patch);
      if (memory !== undefined) next.memory = memories(memory);
      if (abilities !== undefined) {
        if (abilities.workspace) abilities.workspace = await ctx.cleanWorkspace(abilities.workspace);
        next.permissions = abilityPatch(access.agent, abilities);
      }
      if (switches !== undefined) next.permissions = permissionsPatch(access.agent, switches);
      if (skills !== undefined) {
        const selected = skillSelections(skills);
        await ctx.validateSkillSelections({ ...access.agent, workspace: workspaceFor(ctx, memberId, access.agent) }, selected);
        next.skills = selected;
      }
    } else throw fail('Method not allowed.', 405);
    const data = await save(ctx, memberId, access, next, profile, body.expectedRevision);
    ctx.json(res, 200, { success: true, data });
  } catch (error) { ctx.json(res, error.status || 400, { success: false, error: error.message }); }
  return true;
}
