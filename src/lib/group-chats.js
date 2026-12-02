export const isGroupChat = conversation => conversation?.kind === 'group';

/** The most members one group chat holds (ADR-0317; twenty before). */
export const GROUP_CHAT_MAX_MEMBERS = 30;

/** Additive metadata: older private channels remain channels. */
export function conversationLifecycle(source = {}) {
  return {
    kind: isGroupChat(source) ? 'group' : 'channel',
    ...(source.groupCreation?.requestHash ? { groupCreation: source.groupCreation } : {}),
    ...(source.groupConversion?.requestHash ? { groupConversion: source.groupConversion } : {}),
  };
}
