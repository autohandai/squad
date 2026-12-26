// The tools one connected app is offered (ADR-0359): the groups the person
// chose, and only what the connection may do. The broker enforces access
// (server/ownership/mcp-scope.mjs); this keeps an app from being offered, and
// from paying to load, what would be refused.
import { toolKind } from './tool-safety.mjs';

export const TOOL_GROUPS = ['chat', 'tasks', 'admin'];
const words = (value) => value.trim().split(/\s+/);
const CHAT = words(`list_members list_channels get_messages search send_message wait_for_reply interrupt message_member get_conversation get_member_queue
  wait_for_message send_channel_message list_channel_threads list_group_chats get_group_chat wait_for_events attach_file list_pending_approvals
  list_artifacts get_artifact list_memories read_memory`);
const TASKS = words(`list_members assign_task list_tasks get_task update_task reassign_task cancel_task wait_for_reply wait_for_events interrupt get_usage get_changes
  attach_file list_pending_approvals list_workflows run_workflow get_workflow_run list_recipes run_recipe list_routines get_routine run_routine`);
/** Everything that isn't talking or working, so a new tool is never in no group. */
const inGroup = (name, group) => (group === 'chat' ? CHAT.includes(name) : group === 'tasks' ? TASKS.includes(name) : name === 'list_members' || (!CHAT.includes(name) && !TASKS.includes(name)));

/** What `work` access may call besides reading; the broker's WORK list, by tool. */
const WORK_TOOLS = words(`send_message message_member send_channel_message interrupt assign_task update_task reassign_task cancel_task run_workflow run_recipe run_routine
  add_memory attach_file report_bug give_feedback`);
/** With only some members: these need no member, or the broker finds whose it is. */
const WITHOUT_MEMBER = words('list_members list_models attach_file update_task cancel_task get_task run_routine get_routine report_bug give_feedback');
/** These can also reach a channel or the whole squad. */
const WIDER = words('send_message get_messages export_member');

export function parseGroups(value) {
  const groups = String(value || '').split(',').map((part) => part.trim().toLowerCase()).filter(Boolean);
  const unknown = groups.filter((group) => group !== 'all' && !TOOL_GROUPS.includes(group));
  if (unknown.length) throw new Error(`Unknown tool group ${unknown.join(', ')}. Use ${TOOL_GROUPS.join(', ')} or all.`);
  return groups.includes('all') ? [] : groups;
}

export function allowedTools(tools, { access = 'full', memberIds = [], groups = [] } = {}) {
  return tools.filter(({ name, inputSchema }) => {
    if (groups.length && !groups.some((group) => inGroup(name, group))) return false;
    if (access === 'read' && toolKind(name) !== 'read') return false;
    if (access === 'work' && toolKind(name) !== 'read' && !WORK_TOOLS.includes(name)) return false;
    if (memberIds.length && !WITHOUT_MEMBER.includes(name) && (WIDER.includes(name) || !('member_id' in (inputSchema?.properties || {})))) return false;
    return true;
  });
}

const refuse = (message) => Object.assign(new Error(message), { status: 403, code: 'connection_scope' });

/** The tools as this connection may call them. Without limits it is the same object. */
export function scopedTools(tools, definitions, readScope) {
  return new Proxy(tools, {
    get(target, name) {
      const run = target[name];
      if (typeof run !== 'function') return run;
      return async (args = {}, options) => {
        const scope = await readScope();
        if (!definitions.some((tool) => tool.name === name)) return run(args, options);
        if (!allowedTools(definitions, scope).some((tool) => tool.name === name)) throw refuse(`This connection may not use ${name}. The person chooses what an app may do in Squad Settings › Access.`);
        const ids = scope.memberIds || [];
        if (!ids.length) return run(args, options);
        const only = `This connection may only work with ${ids.join(', ')}.`;
        if (args.run_id || args.goal_id) throw refuse('With this connection, name the member: member_id with message_id to wait, or member_id to interrupt.');
        let given = args;
        if (!WITHOUT_MEMBER.includes(name)) {
          if (args.member_id === undefined && ids.length === 1) given = { ...args, member_id: ids[0] };
          else if (args.member_id === undefined) throw refuse(`Pass member_id. ${only}`);
          if (!ids.includes(given.member_id)) throw refuse(only);
        }
        if (name === 'add_memory' && given.scope !== 'member') throw refuse('This connection can save memories for its members only. Pass scope "member".');
        const result = await run(given, options);
        if (name === 'list_members') { const members = result.members.filter((row) => ids.includes(row.id)); return { ...result, members, total: members.length }; }
        if (['get_task', 'get_routine'].includes(name) && !ids.includes(result?.memberId ?? result?.routine?.memberId)) throw refuse(only);
        return result;
      };
    },
  });
}
