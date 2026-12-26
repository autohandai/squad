// What each Squad MCP tool may do, for the client that decides whether to ask
// the person first (ADR-0356). One word per tool, in one place:
//
//   read    changes nothing
//   add     only adds (a message, a member, a run); nothing saved is lost
//   change  overwrites, removes or stops something that exists
//
// `reaches` marks tools whose effect leaves Squad's own records: they start
// an agent, which has its own tools, or send something to another service.
// A tool missing here is announced as the most careful kind, and
// check-control-plane / check-team fail until it is listed.

const words = (value) => value.trim().split(/\s+/);

const OPERATOR = {
  read: words(`list_members list_channels get_messages search wait_for_reply get_conversation get_member_queue wait_for_message
    list_artifacts get_artifact list_memories read_memory list_models list_tasks get_task list_pending_approvals
    get_member_email get_member_profile get_member_computer_use list_skills get_channel get_notification_preferences
    list_channel_threads list_group_chats get_group_chat list_routines get_routine preview_routine
    get_squad_context list_squad_owners get_member_data get_member_files get_member_memories get_squad_data_operation
    list_cloud_backups get_cloud_backup_operation get_usage get_changes list_workflows get_workflow_run list_recipes wait_for_events`),
  add: words(`create_channel send_message message_member assign_task report_bug give_feedback create_member
    add_member_directory create_group_chat send_channel_message create_routine run_routine
    export_squad export_member prepare_squad_import prepare_legacy_recovery download_cloud_backup prepare_cloud_restore
    reconnect_cloud_backups add_memory attach_file run_workflow run_recipe`),
  change: words(`interrupt set_model register_member_email remove_member_email revoke_member_computer_use update_member_profile
    set_member_memories set_member_abilities set_member_permissions set_member_workspace remove_member_directory
    set_member_skills update_channel delete_channel set_channel_notifications set_notification_defaults set_channel_members
    convert_group_chat delete_group_chat update_routine delete_routine rotate_routine_webhook revoke_routine_webhook
    select_squad_owner restore_squad reset_squad_data restart_squad_data save_cloud_backup remove_cloud_backup update_task reassign_task cancel_task update_memory`),
  reaches: words(`send_message message_member assign_task send_channel_message run_routine report_bug give_feedback
    save_cloud_backup remove_cloud_backup list_cloud_backups download_cloud_backup prepare_cloud_restore
    reconnect_cloud_backups register_member_email remove_member_email update_task reassign_task get_usage run_workflow run_recipe`),
};

const MEMBER = {
  read: words(`squad_team squad_recall squad_avatars squad_get_profile squad_channels squad_channel_messages squad_work_plan
    squad_models squad_search_memory squad_memory_graph squad_read_memory squad_dream_log squad_list_recipes
    squad_read_chat squad_member_data squad_member_files squad_requests`),
  // squad_replies hands each reply over once, so a second call differs.
  add: words(`squad_message squad_replies squad_teach squad_remember squad_schedule squad_post_channel squad_create_channel
    squad_assign_task squad_relate_memories squad_save_recipe squad_report_bug squad_give_feedback squad_suggest_teammate
    squad_propose_team squad_ask squad_reply_email squad_export_member`),
  change: words(`squad_forget squad_set_profile squad_set_avatar squad_update_memory squad_task squad_set_fallbacks
    squad_share_memory squad_organize_memory squad_publish_artifact`),
  reaches: words('squad_message squad_teach squad_assign_task squad_report_bug squad_give_feedback squad_reply_email'),
};

const kindOf = (table, name) => ['read', 'add', 'change'].find((kind) => table[kind].includes(name)) || '';

/** The kind a tool is listed as, or "" when nobody has said. Member copies of operator tools follow the original. */
export function toolKind(name) {
  return kindOf(OPERATOR, name) || kindOf(MEMBER, name) || (name.startsWith('squad_') ? kindOf(OPERATOR, name.slice(6)) : '');
}

export function toolAnnotations(name) {
  const kind = toolKind(name);
  const own = name.replace(/^squad_/, '');
  const reaches = !kind || OPERATOR.reaches.includes(name) || MEMBER.reaches.includes(name) || (!kindOf(MEMBER, name) && OPERATOR.reaches.includes(own));
  return { readOnlyHint: kind === 'read', destructiveHint: kind === 'change' || !kind, openWorldHint: reaches };
}

export const withSafety = (tools) => tools.map((tool) => ({ ...tool, annotations: toolAnnotations(tool.name) }));
