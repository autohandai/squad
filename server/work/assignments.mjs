// Durable task intent and execution share the existing per-member queue.
// The task is saved first; the queue deduplicates by task id. A failed write
// leaves a visible blocked commitment, never a claim that work was sent.
import { createHash } from 'node:crypto';
import { taskInputFrom } from './store.mjs';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });

export function createTaskAssignments({ work, queue, dispatcher, prepare, emit = () => {} }) {
  let writing = Promise.resolve();
  const serial = operation => {
    const pending = writing.catch(() => {}).then(operation);
    writing = pending;
    return pending;
  };
  const changed = memberId => emit('work.changed', { memberId });

  async function enqueue(task) {
    try {
      const launch = await prepare(task.memberId);
      const item = await queue.enqueue({ ...launch, ...(task.assignment?.attachments?.length ? { attachments: task.assignment.attachments } : {}), workTaskId: task.id, _teamDepth: task.assignment?.depth || 1, teamMessage: { ancestorIds: task.assignment?.ancestorIds || [] }, text: [
        `Task from ${task.assignment?.fromName || 'the person'}: ${task.title}`,
        task.detail,
        `This is persisted task ${task.id}. Do the work and report its outcome. Do not send an acknowledgement back as a second task.`,
      ].filter(Boolean).join('\n\n') });
      task.assignment = { ...task.assignment, queueItemId: item.id, state: item.status };
      work.replaceTask(task);
      await work.save();
      changed(task.memberId);
      dispatcher.schedule();
      return { status: item.status, taskId: task.id, queueItemId: item.id, toId: task.memberId, message: `Queued ${task.title}.` };
    } catch (error) {
      const blocked = taskInputFrom({ status: 'blocked', outcome: `Not queued: ${error.message}` }, task, { by: 'bridge' });
      blocked.assignment = { ...task.assignment, state: 'failed' };
      work.replaceTask(blocked);
      await work.save();
      changed(task.memberId);
      throw error;
    }
  }

  /** Take the task off its queue. Work already under way stops only when asked. */
  async function dequeue(task, { stop = false } = {}) {
    const id = task.assignment?.queueItemId;
    if (!id) return;
    const item = await queue.get(id).catch(error => { if (error.status === 404) return null; throw error; });
    if (!item || !['queued', 'running'].includes(item.status)) return;
    if (item.status === 'running' && !stop) throw fail('The member is already working on this. Send them a message with message_member, or pass stop_current_work to stop it first.', 409);
    await dispatcher.cancelItem(id, { pause: false });
  }
  const find = id => { const task = work.task(id); if (!task) throw fail('Task not found.', 404); return task; };
  const save = async task => { work.replaceTask(task); await work.save(); changed(task.memberId); return task; };

  return {
    /** Correct a task (ADR-0359). One still waiting is queued again with the new words. */
    revise: (id, { title, detail, stop = false }) => serial(async () => {
      const task = find(id);
      if (title !== undefined && (!String(title).trim() || title.length > 160)) throw fail('Give the task a title under 160 characters.');
      if (detail !== undefined && detail.length > 2000) throw fail('Keep the detail under 2000 characters.');
      if (task.status === 'done') throw fail('This task is finished. Assign a new one instead.', 409);
      const queued = Boolean(task.assignment);
      if (queued) { await prepare(task.memberId); await dequeue(task, { stop }); }
      const next = taskInputFrom({ ...(title !== undefined ? { title } : {}), ...(detail !== undefined ? { detail } : {}), ...(queued ? { status: 'open', outcome: '' } : {}) }, task, { by: 'person' });
      next.assignment = queued ? { ...task.assignment, queueItemId: '', state: 'pending' } : task.assignment;
      await save(next);
      return queued ? enqueue(next) : { status: next.status, taskId: id, toId: next.memberId };
    }),
    /** Give a task to another member, whole. The first one is stopped only when asked. */
    reassign: (id, { memberId, stop = false }) => serial(async () => {
      const task = find(id);
      if (task.recurring) throw fail('This task belongs to an automation. Change the automation instead.', 409);
      if (task.status === 'done') throw fail('This task is finished. Assign a new one instead.', 409);
      if (task.memberId === memberId) throw fail('This member already has the task.', 409);
      await prepare(memberId);
      await dequeue(task, { stop });
      const from = task.memberId;
      const next = { ...taskInputFrom({ status: 'open', outcome: '' }, task, { by: 'person' }), memberId };
      next.history = [...next.history, { at: new Date().toISOString(), by: 'person', event: 'reassigned', note: `from ${from} to ${memberId}` }].slice(-30);
      next.assignment = { ...(task.assignment || { fromId: 'person', fromName: 'the person', requestKey: '', digest: '', depth: 1, ancestorIds: [] }), queueItemId: '', state: 'pending' };
      await save(next);
      changed(from);
      return enqueue(next);
    }),
    /** Stop a task and keep it, blocked, with why. Nothing is deleted. */
    cancel: (id, { reason = '' } = {}) => serial(async () => {
      const task = find(id);
      if (task.recurring) throw fail('This task belongs to an automation. Change the automation instead.', 409);
      if (task.status === 'done') throw fail('This task is already finished.', 409);
      await dequeue(task, { stop: true });
      const next = taskInputFrom({ status: 'blocked', outcome: `Cancelled${reason ? `: ${reason}` : '.'}` }, task, { by: 'person' });
      next.assignment = task.assignment ? { ...task.assignment, queueItemId: '', state: 'cancelled' } : task.assignment;
      return save(next);
    }),
    assign: input => serial(async () => {
      await work.load();
      const { from, to, title, detail = '', requestId, depth = 1, ancestorIds = [], attachments = [] } = input;
      if (!from?.id || !to?.id || from.id === to.id) throw fail('Choose another saved member for this task.');
      if (!String(title || '').trim() || title.length > 160 || detail.length > 2000) throw fail('Give the task a title under 160 characters and detail under 2000.');
      const key = createHash('sha256').update(JSON.stringify([from.id, requestId])).digest('hex');
      const digest = createHash('sha256').update(JSON.stringify([to.id, title, detail])).digest('hex');
      const deleted = work.deletedTasks().find(task => task.requestKey === key);
      if (deleted) throw fail('The person deleted this task. This request cannot create it again.', 409);
      let task = work.tasks().find(task => task.assignment?.requestKey === key);
      if (task) {
        if (task.assignment.digest !== digest) throw fail('This request id was already used for different work.', 409);
        if (task.assignment.queueItemId) {
          const item = await queue.get(task.assignment.queueItemId);
          return { status: item.status, taskId: task.id, queueItemId: item.id, toId: task.memberId, duplicate: true };
        }
      } else {
        // Resolve and validate the saved target before recording a commitment.
        await prepare(to.id);
        task = taskInputFrom({ title, detail }, null, from.id === 'person' ? { memberId: to.id, source: 'person', by: 'person' } : { memberId: to.id, source: 'handoff', by: 'member' });
        task.assignment = { fromId: from.id, fromName: from.name || from.id, requestKey: key, digest, queueItemId: '', state: 'pending', depth, ancestorIds, ...(attachments.length ? { attachments: attachments.slice(0, 20).map(({ id, name, kind, mime, size }) => ({ id, name, kind, mime, size })) } : {}) };
        work.replaceTask(task);
        await work.save();
      }
      return enqueue(task);
    }),
    enqueue: id => serial(async () => {
      const task = work.task(id);
      if (!task) throw fail('Task not found.', 404);
      if (task.assignment?.queueItemId) throw fail('This task already has a queued or completed run.', 409);
      return enqueue(task);
    }),
    remove: id => serial(async () => {
      const task = work.task(id);
      if (!task) throw fail('Task not found.', 404);
      // Cancel exactly this item before deleting the commitment. A completion
      // event waits for this same lock and cannot put the task back.
      if (task.assignment?.queueItemId) {
        try { await dispatcher.cancelItem(task.assignment.queueItemId, { pause: false }); }
        catch (error) { if (error.status !== 404) throw error; }
      }
      work.removeTask(id);
      await work.save();
      changed(task.memberId);
      return task;
    }),
    sync: id => serial(async () => {
      const item = await queue.get(id);
      if (!item.workTaskId) return;
      const task = work.task(item.workTaskId);
      if (!task || task.memberId !== item.memberId) return;
      // The end of an entry this task has since replaced says nothing about it.
      if (task.assignment?.queueItemId && task.assignment.queueItemId !== id) return;
      const status = item.status === 'done' ? 'done' : item.status === 'running' ? 'doing' : ['failed', 'cancelled'].includes(item.status) ? 'blocked' : 'open';
      const next = taskInputFrom({ status, ...(item.status === 'done' ? { outcome: item.reply } : item.error ? { outcome: item.error } : {}) }, task, { by: 'bridge' });
      next.assignment = { ...task.assignment, queueItemId: id, state: item.status };
      work.replaceTask(next);
      await work.save();
      changed(task.memberId);
    }),
  };
}
