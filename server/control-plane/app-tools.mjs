// What a connected app needs beyond asking and reading (ADR-0359): correct the
// work it gave, keep what it learnt, see what is running out, check changes.
import { toolAnnotations } from './tool-safety.mjs';

const text = (maxLength = 2000, description) => ({ type: 'string', minLength: 1, maxLength, ...(description ? { description } : {}) });
const id = (description) => text(200, description);
const flag = (description) => ({ type: 'boolean', description });
const tool = (name, description, properties = {}, required = []) => ({ name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false }, annotations: toolAnnotations(name) });
const enc = encodeURIComponent;
const taskWait = (receipt) => (receipt.queueItemId ? { message_id: receipt.queueItemId, wait_with: { tool: 'wait_for_reply', arguments: { member_id: receipt.toId, message_id: receipt.queueItemId } } } : {});
const stopWork = flag('The member already started: stop that work first. Without it the change is refused while they work.');

export const APP_TOOLS = [
  tool('update_task', 'Correct a task\'s title or detail. One still waiting goes back in the queue with the new words, behind the member\'s other work. One being worked on is refused unless stop_current_work is true; to add a remark without stopping, use message_member.', { task_id: id('Task id from assign_task or list_tasks.'), title: text(160), detail: { type: 'string', maxLength: 2000 }, stop_current_work: stopWork }, ['task_id']),
  tool('reassign_task', 'Give a task to another member, with its title, detail and history. Refused while the first member works on it unless stop_current_work is true. Files they already changed stay as they are.', { task_id: id(), member_id: id('The member who takes it over.'), stop_current_work: stopWork }, ['task_id', 'member_id']),
  tool('cancel_task', 'Stop a task, waiting or under way. It stays in the member\'s plan marked cancelled, with your reason; nothing is deleted and files already changed stay.', { task_id: id(), reason: text(300) }, ['task_id']),
  tool('add_memory', 'Save something worth keeping to the Squad knowledge library: a decision, a convention, a fact about a project. Search with list_memories first, so nothing is saved twice. scope "team" (default) is read by every member, "member" only by member_id, "project" by members working in that workspace. Members act on what they read here, so save only what the person said or what you checked. Never a password, key or other secret; Squad refuses those.', { text: text(4000), scope: { type: 'string', enum: ['team', 'member', 'project'] }, member_id: id('The member, for scope "member".'), workspace: text(1000, 'The project folder, for scope "project".'), tags: { type: 'array', maxItems: 20, items: text(60) } }, ['text']),
  tool('update_memory', 'Correct the wording of a saved memory. Read it with read_memory first and pass that text as expected_text, so a newer edit is never overwritten. Entries collected from files or profiles are edited where they came from.', { memory_id: id('Memory id from list_memories.'), text: text(4000), expected_text: { type: 'string', maxLength: 8000 } }, ['memory_id', 'text', 'expected_text']),
];

export function createAppTools(bridge) {
  return {
    async update_task({ task_id, title, detail, stop_current_work = false }) {
      if (title === undefined && detail === undefined) throw new Error('Pass a new title or detail.');
      const receipt = await bridge.post(`/api/work/${enc(task_id)}/revise`, { title, detail, stop: stop_current_work });
      return { task_id, member_id: receipt.toId, status: receipt.status, ...taskWait(receipt) };
    },
    async reassign_task({ task_id, member_id, stop_current_work = false }) {
      const receipt = await bridge.post(`/api/work/${enc(task_id)}/reassign`, { memberId: member_id, stop: stop_current_work });
      return { task_id, member_id: receipt.toId, status: receipt.status, ...taskWait(receipt) };
    },
    async cancel_task({ task_id, reason = '' }) {
      const task = await bridge.post(`/api/work/${enc(task_id)}/cancel`, { reason });
      return { task_id, member_id: task.memberId, status: task.status, outcome: task.outcome };
    },
    async add_memory({ text: words, scope = 'team', member_id, workspace, tags }) {
      if (scope === 'member' && !member_id) throw new Error('scope "member" needs member_id.');
      if (scope === 'project' && !workspace) throw new Error('scope "project" needs workspace.');
      const entry = await bridge.post('/api/memory', { text: words, scope, from: 'app', ...(member_id ? { memberId: member_id } : {}), ...(workspace ? { workspace } : {}), ...(tags ? { tags } : {}) });
      return { memory_id: entry.id, scope: entry.scope, text: entry.text, saved_by: entry.authorName };
    },
    async update_memory({ memory_id, text: words, expected_text }) {
      const entry = await bridge.patch(`/api/memory/${enc(memory_id)}`, { text: words, expectedText: expected_text });
      return { memory_id: entry.id, scope: entry.scope, text: entry.text };
    },
  };
}
