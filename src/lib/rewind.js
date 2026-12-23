// Rewind (ADR-0350): take a chat back to before one of the person's messages.
// Pure, so scripts/check-rewind.mjs runs it from Node.
import { conversationRestoreMessages } from "./shared-conversations.js";

/** The request a message belongs to; older rows carry it only in their id. */
export function messageRequestId(message) {
  return String(message?.requestId || "") || String(message?.id || "").match(/^((?:chat|queue)-.+)-[ua]$/)?.[1] || "";
}

/** The person's own messages; not a handoff from another member, nor a `!command`. */
export function canRewindTo(message) {
  return message?.role === "user" && !message.handoffId && !/^shell-u-/.test(String(message.id || "")) && Boolean(String(message.body || "").trim() || message.attachments?.length);
}

/**
 * What stays and what leaves when the chat goes back to before `messageId`,
 * or null when that message isn't one to go back to. `after` counts the shown
 * messages that leave besides the chosen one.
 */
export function rewindPlan(messages, messageId) {
  const list = Array.isArray(messages) ? messages : [];
  const index = list.findIndex((message) => message?.id === messageId);
  if (index < 0 || !canRewindTo(list[index])) return null;
  const kept = list.slice(0, index);
  const dropped = list.slice(index);
  const stays = new Set(kept.map(messageRequestId).filter(Boolean));
  return {
    message: list[index], kept, dropped,
    after: dropped.filter((message) => !message.superseded).length - 1,
    requestId: messageRequestId(list[index]),
    forget: [...new Set(dropped.map(messageRequestId))].filter((id) => id && !stays.has(id)),
  };
}

/** Why this chat can't be rewound now, in a sentence, or "". */
export function rewindRefusal(messages, { busy = false, queued = 0, name = "The member" } = {}) {
  if (busy) return `Wait for ${name}’s reply to finish, or stop it, before rewinding.`;
  if (queued) return "Send or remove the messages waiting above the box before rewinding.";
  // The whole chat is kept and must be able to come back: never trim it.
  if (!conversationRestoreMessages(messages)) return "This chat is too long to rewind. Start a new chat instead; this one stays in History.";
  return "";
}

/** What reached the chat after `known` was read. */
export function arrivedSince(known, latest) {
  const ids = new Set(known.map((message) => message.id));
  return (latest || []).filter((message) => !ids.has(message.id));
}

/**
 * The chat as it was, plus anything posted since the rewind. When both no
 * longer fit in one chat, the old one comes back alone and `putAway` says the
 * newer one must be kept in History first.
 */
export function undoneChat(previous, current) {
  const messages = [...previous, ...arrivedSince(previous, current)];
  return conversationRestoreMessages(messages) ? { messages, putAway: false } : { messages: previous, putAway: true };
}

/** The rewound words back in the box, above anything already typed there. */
export function rewoundDraft(body, draft) {
  return [String(body || "").trim(), String(draft || "").trim()].filter(Boolean).join("\n\n");
}
