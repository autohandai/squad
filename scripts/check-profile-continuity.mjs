// Exercise the bridge's actual member saves, including an older window that
// sends just the fields required for a launch (issues #94 and #99).
import assert from 'node:assert/strict';
import { createAgentChannelActions } from '../server/agent-channel-actions.mjs';

const state = { agentChannelAccess: {} };
const actions = createAgentChannelActions({
  sanitizeId: id => id, store: { read: async () => state, mutate: change => change(state) },
});
const agent = {
  id: 'tui', name: 'Tūī', role: 'Developer', workspace: '/work/roster',
  projects: [{ path: '/work/roster' }], permissions: { permissionMode: 'restricted' },
  harness: { id: 'codex' }, launch: { policy: 'restricted' }, status: 'online'
};
await actions.setAccess(agent.id, { agent });
const edit = { instructions: 'Review the changes.' };
await actions.setAccess(agent.id, {
  agent: { id: agent.id, name: agent.name, permissions: { permissionMode: 'unrestricted' } },
  profilePatch: edit, changed: ['instructions'],
});
const saved = (await actions.memberAccess(agent.id)).agent;
for (const field of ['workspace', 'projects', 'harness', 'permissions', 'launch', 'role', 'status'])
  assert.deepEqual(saved[field], agent[field], 'profile edit preserves ' + field);
assert.equal(saved.instructions, edit.instructions);
const changed = { workspace: '/work/other', projects: [{ path: '/work/other' }] };
await actions.setAccess(agent.id, { agent: saved, profilePatch: changed, changed: Object.keys(changed) });
const moved = (await actions.memberAccess(agent.id)).agent;
assert.equal(moved.workspace, changed.workspace);
await actions.setAccess(agent.id, { agent: moved, profilePatch: { workspace: '', projects: [] }, changed: ['workspace', 'projects'] });
assert.equal((await actions.memberAccess(agent.id)).agent.workspace, '', 'clearing the folder explicitly works');
console.log('PASS member edits preserve unrelated fields and allow explicit folder changes.');

const imported = { ...agent, id: 'import', workspace: '' };
await actions.setAccess(imported.id, { agent: imported, creation: { requestHash: 'a'.repeat(64) } });
const fromProject = (await actions.memberAccess(imported.id)).agent;
assert.equal(fromProject.workspace, '/work/roster', 'a project-only import gets a real work folder');
assert.equal(fromProject.permissions.permissionMode, 'restricted', 'choosing a folder grants nothing else');
