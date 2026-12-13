import { realpath } from 'node:fs/promises';
import { createManagementTools, MANAGED_MANAGEMENT_NAMES } from '../control-plane/management.mjs';
import { MEMBER_LEVELS, managesTeam, memberLevel, teamToolPolicy, usesConnectors } from '../../src/lib/permission-policy.js';

const refused = message => Object.assign(new Error(message), { status: 403 });

/** What a set_member_permissions request grants beyond the acting member's own permissions, in words; "" when nothing. */
export function grantsBeyond(own = {}, args = {}) {
  const asked = MEMBER_LEVELS.find(level => level.id === args.level);
  const beyond = [];
  if (asked && asked.rank > memberLevel(own).rank) beyond.push(`“${asked.label}”`);
  if (args.manage_team === true && !managesTeam(own)) beyond.push('Manage the team');
  if (args.connectors === true && !usesConnectors(own)) beyond.push('connectors');
  return beyond.join(', ');
}

// Both MCP surfaces use the same operator routes. This adapter adds the
// executing member's current policy and bounded, operation-specific consent.
export function createSquadManagement({ actions, request, askPerson, timeoutMs = 24_000 }) {
  return async (toolName, input, session, assertCurrent) => {
    const signal = AbortSignal.timeout(timeoutMs);
    const name = toolName.replace(/^squad_/, '');
    if (!MANAGED_MANAGEMENT_NAMES.includes(name)) throw refused('Unsupported Squad-management tool.');
    const args = structuredClone(input);
    let approved = false;
    async function actor() {
      signal.throwIfAborted();
      assertCurrent();
      const saved = await actions().memberAccess(session.memberId);
      if (!saved?.agent || saved.removed) throw refused('The acting member is no longer available.');
      // Manage the team covers group chats, channels, routines and other
      // members' permissions too (ADR-0317); a saved block still wins.
      const policy = teamToolPolicy(saved.agent.permissions || {}, toolName, session.workspace);
      if (policy === 'block') throw refused('Member management is blocked by your saved tool permissions.');
      return { agent: saved.agent, policy };
    }
    const initial = await actor();
    // A member never grants more than it has itself without the person's
    // say-so (ADR-0317): a higher level, Manage the team, or connectors.
    const beyondOwn = name === 'set_member_permissions' ? grantsBeyond(initial.agent.permissions || {}, args) : '';
    if (initial.policy !== 'allow' || beyondOwn) {
      if (!askPerson) throw refused(beyondOwn ? `Only the person can grant ${beyondOwn}; you do not have it yourself.` : 'This operation needs the person’s confirmation in Squad or an Allow tool setting.');
      const response = await askPerson({ runId: session.runId, memberId: session.memberId,
        question: `${initial.agent.name} requests ${toolName}${beyondOwn ? ` (grants ${beyondOwn}, more than ${initial.agent.name} has)` : ''}:\n${JSON.stringify(args).slice(0, 1750)}`,
        options: ['Allow once', 'Deny'], waitMs: 15_000 });
      if (response?.status === 'answered' && response.answer !== 'Allow once') throw refused('Not applied: the person denied this operation.');
      if (response?.status !== 'answered') throw refused('Not applied: the person did not answer in time. Ask them in your reply, or ask them to turn on Manage the team for you.');
      approved = true;
    }
    async function checked(path, method = 'GET', value) {
      if (path.startsWith('/api/group-chats')) {
        const scoped = new URL(path, 'http://localhost');
        scoped.searchParams.set('actor_id', session.memberId);
        path = scoped.pathname + scoped.search;
      }
      const current = await actor();
      if (current.policy !== 'allow' && !approved) throw refused('Permissions changed; ask the person before retrying.');
      if (method !== 'GET' && value?.workspace) {
        let target = current.agent;
        if (path === '/api/routines') target = (await actions().memberAccess(value.memberId))?.agent;
        if (path.startsWith('/api/routines/')) {
          const routine = await request(path, 'GET', undefined, { signal });
          target = (await actions().memberAccess(routine.memberId))?.agent;
        }
        const folders = [...(target?.projects || []).map(project => project.path), target?.workspace].filter(Boolean);
        const requestedFolders = path.endsWith('/workspace') && Array.isArray(value.directories)
          ? [value.workspace, ...value.directories] : [value.workspace];
        const permitted = await Promise.all(folders.map(folder => realpath(folder).catch(() => '')));
        const requested = await Promise.all(requestedFolders.map(folder => realpath(folder)));
        if (requested.some(folder => !permitted.includes(folder))) {
          // Name the folders the actor may actually use and the remedy, so a
          // refusal is actionable instead of a dead end. The rule itself is
          // unchanged: management never grants a folder the actor does not hold.
          const available = [...new Set(folders.filter((_, index) => permitted[index]))];
          const remedy = name === 'create_member'
            ? 'Omit the workspace to inherit an assigned folder, or pass an empty workspace to create the member with no folder.'
            : 'Choose an assigned folder or ask the person to add it in Squad.';
          throw refused(`Choose folders already assigned to the acting member; management does not grant a new folder. ${available.length
            ? `This member may use: ${available.join(', ')}.`
            : 'No folder is assigned yet.'} ${remedy}`);
        }
        if (path.endsWith('/workspace')) {
          const targetId = decodeURIComponent(path.split('/')[4]);
          const targetAccess = await actions().memberAccess(targetId);
          if (!targetAccess?.agent || targetAccess.removed) throw refused('The target member is no longer available.');
          const targetFolders = [...(targetAccess.agent.projects || []).map(project => project.path), targetAccess.agent.workspace].filter(Boolean);
          const granted = await Promise.all(targetFolders.map(folder => realpath(folder).catch(() => '')));
          if (requested.some(folder => !granted.includes(folder))) throw refused('Choose folders already assigned to the target member. Broader folder grants require the person’s operator connection or app.');
        }
      }
      const latest = await actor();
      if (latest.policy !== 'allow' && !approved) throw refused('Permissions changed; ask the person before retrying.');
      assertCurrent();
      if (name === 'create_member' && path === '/api/control-plane/members' && method === 'POST') {
        value = { ...value, creatingMemberId: session.memberId };
      }
      const result = await request(path, method, value, { signal });
      signal.throwIfAborted();
      assertCurrent();
      return result;
    }
    if (name === 'create_member') {
      args.request_id = `${session.memberId}:${args.request_id}`;
      const folders = [initial.agent.workspace, ...(initial.agent.projects || []).map(project => project.path)].filter(Boolean);
      args.workspace ??= folders.includes(session.workspace) ? session.workspace : folders[0] || '';
    }
    if (name === 'create_group_chat' && args.request_id) args.request_id = `${session.memberId}:${args.request_id}`;
    const tools = createManagementTools({ get: path => checked(path), post: (path, value) => checked(path, 'POST', value), patch: (path, value) => checked(path, 'PATCH', value), delete: path => checked(path, 'DELETE') });
    return tools[name](args);
  };
}
