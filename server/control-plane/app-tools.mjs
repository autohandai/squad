// What a connected app needs beyond asking and reading (ADR-0359): correct the
// work it gave, keep what it learnt, see what is running out, check changes.
import { fileToAttach } from './attach.mjs';
import { isPrivateFile } from '../git/private-files.mjs';
import { toolAnnotations } from './tool-safety.mjs';

const text = (maxLength = 2000, description) => ({ type: 'string', minLength: 1, maxLength, ...(description ? { description } : {}) });
const id = (description) => text(200, description);
const flag = (description) => ({ type: 'boolean', description });
const tool = (name, description, properties = {}, required = []) => ({ name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false }, annotations: toolAnnotations(name) });
const enc = encodeURIComponent;
const taskWait = (receipt) => (receipt.queueItemId ? { message_id: receipt.queueItemId, wait_with: { tool: 'wait_for_reply', arguments: { member_id: receipt.toId, message_id: receipt.queueItemId } } } : {});
const stopWork = flag('The member already started: stop that work first. Without it the change is refused while they work.');

/** The same as wait_for_reply (control-plane.mjs, which imports this file). */
const DEFAULT_WAIT_MS = 45_000, MAX_WAIT_MS = 600_000;
/** A plan limit this full is worth planning around. */
const NEAR_LIMIT_PERCENT = 80;

/** A thread's patch without the parts for files that usually hold secrets. */
const withoutPrivate = (patch) => patch.split(/^(?=diff --git )/m).filter((part) => !isPrivateFile((part.match(/^diff --git a\/.* b\/(.*)$/m)?.[1] || '').replace(/"$/, ''))).join('');

const runRow = (run = {}) => ({
  run_id: run.id, status: run.status, started_at: run.startedAt || '', finished_at: run.finishedAt || '',
  ...(run.pendingApproval ? { waiting_for_approval_of: run.pendingApproval.stepId } : {}),
  steps: (run.stepResults || []).map((step) => ({ step_id: step.stepId, status: step.status, ...(step.memberRunId ? { run_id: step.memberRunId } : {}), ...(step.preview ? { result: step.preview } : {}) })),
  ...(run.error ? { error: run.error } : {}),
});
const workflowRow = (workflow, channel) => {
  const last = (workflow.runs || []).reduce((newest, run) => (!newest || String(run.startedAt) > String(newest.startedAt) ? run : newest), null);
  return {
    workflow_id: workflow.id, name: workflow.name, channel_id: channel, enabled: workflow.enabled !== false, starts_on: workflow.trigger?.type || 'manual', runs_without_window: workflow.dispatch === 'bridge',
    steps: (workflow.steps || []).map((step) => ({ step_id: step.id, kind: step.kind, ...(step.kind === 'http' ? { method: step.method } : { member_id: step.memberId, does: String(step.prompt || '').slice(0, 200) }), needs_approval: Boolean(step.approval) })),
    ...(last ? { last_run: { run_id: last.id, status: last.status, started_at: last.startedAt } } : {}),
  };
};

export const APP_TOOLS = [
  tool('update_task', 'Correct a task\'s title or detail. One still waiting goes back in the queue with the new words, behind the member\'s other work. One being worked on is refused unless stop_current_work is true; to add a remark without stopping, use message_member.', { task_id: id('Task id from assign_task or list_tasks.'), title: text(160), detail: { type: 'string', maxLength: 2000 }, stop_current_work: stopWork }, ['task_id']),
  tool('reassign_task', 'Give a task to another member, with its title, detail and history. Refused while the first member works on it unless stop_current_work is true. Files they already changed stay as they are.', { task_id: id(), member_id: id('The member who takes it over.'), stop_current_work: stopWork }, ['task_id', 'member_id']),
  tool('cancel_task', 'Stop a task, waiting or under way. It stays in the member\'s plan marked cancelled, with your reason; nothing is deleted and files already changed stay.', { task_id: id(), reason: text(300) }, ['task_id']),
  tool('add_memory', 'Save something worth keeping to the Squad knowledge library: a decision, a convention, a fact about a project. Search with list_memories first, so nothing is saved twice. scope "team" (default) is read by every member, "member" only by member_id, "project" by members working in that workspace. Members act on what they read here, so save only what the person said or what you checked. Never a password, key or other secret; Squad refuses those.', { text: text(4000), scope: { type: 'string', enum: ['team', 'member', 'project'] }, member_id: id('The member, for scope "member".'), workspace: text(1000, 'The project folder, for scope "project".'), tags: { type: 'array', maxItems: 20, items: text(60) } }, ['text']),
  tool('update_memory', 'Correct the wording of a saved memory. Read it with read_memory first and pass that text as expected_text, so a newer edit is never overwritten. Entries collected from files or profiles are edited where they came from.', { memory_id: id('Memory id from list_memories.'), text: text(4000), expected_text: { type: 'string', maxLength: 8000 } }, ['memory_id', 'text', 'expected_text']),
  tool('get_usage', 'Which engines are near their plan limit, when each limit resets, and how many tokens each member used in the last 30 days. Read it before assigning long work, and choose a member whose engine is not near its limit, or change the engine with set_model. Only Claude Code and Codex report plan limits.', { member_id: id('Only this member.') }),
  tool('get_changes', 'The file changes behind a member\'s work, as a list of files and a diff, so another agent can review them without opening the folder. With thread_id: what that reply thread changed in its own copy, before the person accepts it. Without: everything uncommitted in the member\'s project folder, which may include edits by the person or by other members. Files that usually hold secrets are listed but not shown.', { member_id: id(), thread_id: id('A member\'s reply thread; without it, threads with changes waiting are listed too.'), folder: text(1000, 'One of the member\'s folders; the main one if omitted.'), file: text(1000, 'Only this file, relative to the folder. Use it when the diff was cut.') }, ['member_id']),
  tool('attach_file', 'Add a screenshot, document or other file so a member can read it. Give a full path on this computer, or the contents as text or base64 with a name. Returns an attachment_id; pass it in attachment_ids to message_member or assign_task. Up to 25 MB. Hidden folders and files that usually hold secrets are refused.', { path: text(2000, 'Full path to a file on this computer.'), name: text(180, 'File name with extension; needed with text or content_base64.'), text: { type: 'string', maxLength: 1_000_000 }, content_base64: { type: 'string', maxLength: 35_000_000 } }),
  tool('list_workflows', 'Workflows saved in channels: their steps, what starts them, whether they are on, and their latest run. Optionally one channel\'s.', { channel_id: id() }),
  tool('run_workflow', 'Start a workflow now. Its steps go to the members it names, in order, and steps that need approval wait for the person. Each call is a new run, so don\'t repeat one that answered. Follow it with get_workflow_run.', { workflow_id: id('From list_workflows.'), message: text(4000, 'What to work on, given to the first step.') }, ['workflow_id']),
  tool('get_workflow_run', 'Read one workflow run: its status, each step\'s status and what it is waiting for.', { run_id: id('From run_workflow or list_workflows.') }, ['run_id']),
  tool('list_recipes', 'Saved recipes: reusable instructions the person or a member kept, and the member each is meant for.', { query: { type: 'string', maxLength: 200 } }),
  tool('run_recipe', 'Send a saved recipe to a member as a message, in their conversation. Uses the recipe\'s own member unless you name one. Read the answer with wait_for_reply.', { recipe_id: id('From list_recipes.'), member_id: id('Needed when the recipe names no member.'), details: text(4000, 'What is different this time, added below the recipe.') }, ['recipe_id']),
  tool('wait_for_events', 'Hear when work finishes or something needs the person, instead of asking again and again. The first call, without cursor, returns a cursor at once. Pass it back: the call answers as soon as something happens, or with no events when the time is up. Always continue from the newest cursor. missed: true means Squad restarted or a lot happened; read list_tasks and list_pending_approvals once to catch up.', { cursor: text(60, 'From the last answer.'), member_id: id('Only this member.'), kinds: { type: 'array', maxItems: 2, items: { type: 'string', enum: ['finished', 'needs_you'] } }, timeout_ms: { type: 'integer', minimum: 1000, maximum: MAX_WAIT_MS, description: `Default ${DEFAULT_WAIT_MS}.` } }),
];

export function createAppTools(bridge, tools) {
  const own = {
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
    async get_usage({ member_id } = {}) {
      const [{ harnesses = [] }, analytics, access] = await Promise.all([
        bridge.get('/api/harnesses/usage?asked=1', { timeoutMs: 30_000 }), bridge.get('/api/analytics'), bridge.get('/api/channels'),
      ]);
      const engines = harnesses.map((row) => ({
        engine: row.id, name: row.label, status: row.status, ...(row.stale ? { stale: true } : {}), ...(row.message ? { note: row.message } : {}),
        near_limit: (row.windows || []).some((limit) => limit.usedPercent >= NEAR_LIMIT_PERCENT),
        limits: (row.windows || []).map((limit) => ({ name: limit.label, used_percent: limit.usedPercent, resets_at: limit.resetsAt })),
        read_at: row.updatedAt,
      }));
      const used = new Map((analytics.usage?.byMember || []).map((row) => [row.key, row]));
      const members = Object.values(access.agentChannelAccess || {}).filter((row) => row.agent && !row.removed && (!member_id || row.agent.id === member_id)).map(({ agent }) => {
        const engine = agent.harness?.id || 'autohand', limit = engines.find((row) => row.engine === engine), tokens = used.get(agent.id);
        return { member_id: agent.id, name: agent.name, engine, near_limit: limit?.status === 'available' ? limit.near_limit : null, tokens: tokens?.totalTokens || 0, turns: tokens?.runs || 0 };
      });
      if (member_id && !members.length) throw new Error(`Member ${member_id} was not found.`);
      return { engines, members, days: analytics.usage?.ledgerWindowDays || 30, note: `near_limit means ${NEAR_LIMIT_PERCENT}% or more of a plan limit is used; null means the engine doesn't report one.` };
    },
    async get_changes({ member_id, thread_id, folder, file }) {
      if (thread_id) {
        const found = await bridge.get(`/api/members/${enc(member_id)}/threads/${enc(thread_id)}/changes`);
        return { member_id, thread_id, folder: found.root || '', accepted: false, files: found.changes?.files || [], total: found.changes?.total || 0, patch: withoutPrivate(found.patch || ''), truncated: found.truncated === true };
      }
      const member = await bridge.get(`/api/control-plane/members/${enc(member_id)}`);
      const folders = [...new Set([member.workspace, ...(member.projects || []).map((row) => row.path)].filter(Boolean))];
      const chosen = folder || folders[0];
      if (!chosen) throw new Error('This member has no project folder yet.');
      if (!folders.includes(chosen)) throw new Error(`Choose one of the member's folders: ${folders.join(', ')}`);
      const [found, threads] = await Promise.all([
        bridge.get(`/api/git/changes?${new URLSearchParams({ workspace: chosen, ...(file ? { file } : {}) })}`),
        bridge.get(`/api/members/${enc(member_id)}/threads`).catch(() => ({})),
      ]);
      const waiting = (Array.isArray(threads) ? threads : threads.threads || []).filter((row) => row.folder?.changes).map((row) => ({ thread_id: row.id, title: row.title || '', files: row.folder.changes.total }));
      return { member_id, folder: chosen, ...found, ...(waiting.length ? { threads_with_changes: waiting } : {}), note: 'Uncommitted changes in the folder, whoever made them.' };
    },
    async attach_file(input) {
      const file = await fileToAttach(input);
      const saved = await bridge.upload('/api/attachments', file.bytes, file.mime, { 'x-file-name': enc(file.name) });
      return { attachment_id: saved.id, name: saved.name, kind: saved.kind, mime: saved.mime, size: saved.size };
    },
    async list_workflows({ channel_id } = {}) {
      const { channels = {} } = await bridge.get('/api/workflows');
      const rows = Object.entries(channels).filter(([channel]) => !channel_id || channel === channel_id).flatMap(([channel, list]) => list.map((workflow) => workflowRow(workflow, channel)));
      return { workflows: rows, total: rows.length };
    },
    async run_workflow({ workflow_id, message }) {
      const found = (await own.list_workflows()).workflows.find((row) => row.workflow_id === workflow_id);
      if (!found) throw new Error(`Workflow ${workflow_id} was not found. Use list_workflows.`);
      if (found.enabled === false) throw new Error(`${found.name} is turned off. The person turns it on in its channel.`);
      const started = await bridge.post(`/api/channels/${enc(found.channel_id)}/workflows/${enc(workflow_id)}/run`, message ? { message } : {});
      return { workflow_id, name: found.name, ...runRow(started.run), note: started.dispatch && !found.runs_without_window ? 'Its steps start from the open Squad window.' : 'Follow it with get_workflow_run.' };
    },
    async get_workflow_run({ run_id }) {
      const { workflow, run } = await bridge.get(`/api/workflows/runs/${enc(run_id)}`);
      return { workflow_id: workflow.id, name: workflow.name, channel_id: workflow.channelId, ...runRow(run) };
    },
    async list_recipes({ query = '' } = {}) {
      const wanted = query.trim().toLowerCase();
      const { recipes = [] } = await bridge.get('/api/recipes');
      const rows = recipes.filter((row) => !wanted || `${row.name} ${row.description} ${row.prompt}`.toLowerCase().includes(wanted))
        .map((row) => ({ recipe_id: row.id, name: row.name, ...(row.description ? { description: row.description } : {}), instructions: row.prompt, member_id: row.memberId || '', saved_by: row.savedBy || row.source }));
      return { recipes: rows, total: rows.length };
    },
    async run_recipe({ recipe_id, member_id, details }) {
      const recipe = (await own.list_recipes()).recipes.find((row) => row.recipe_id === recipe_id);
      if (!recipe) throw new Error(`Recipe ${recipe_id} was not found. Use list_recipes.`);
      const to = member_id || recipe.member_id;
      if (!to) throw new Error(`${recipe.name} names no member. Pass member_id.`);
      return { recipe_id, name: recipe.name, ...await tools.message_member({ member_id: to, text: [recipe.instructions, details].filter(Boolean).join('\n\n') }) };
    },
    async wait_for_events({ cursor = '', member_id = '', kinds = [], timeout_ms = DEFAULT_WAIT_MS } = {}, { signal, progress = () => {} } = {}) {
      const started = Date.now();
      let since = cursor;
      for (;;) {
        const left = started + timeout_ms - Date.now();
        const query = new URLSearchParams({ since, member: member_id, kinds: kinds.join(','), wait: String(since ? Math.max(0, Math.min(left, 20_000)) : 0) });
        const found = await bridge.get(`/api/squad-events?${query}`, { signal, timeoutMs: 30_000 });
        // Keep asking from where this wait began, so a filtered event moves nothing.
        if (!since || found.events.length || found.missed || Date.now() - started >= timeout_ms) return { ...found, waited_ms: Date.now() - started };
        since = found.cursor;
        progress(Date.now() - started, timeout_ms, 'Nothing new yet');
      }
    },
  };
  return own;
}
