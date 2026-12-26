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
  };
}
