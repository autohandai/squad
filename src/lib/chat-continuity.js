// Handoff between Mac and iPhone (ADR-0327). Pure: no React, no DOM,
// importable from Node checks.
//
// The chat on screen is advertised to the person's other Apple devices as an
// NSUserActivity of type CHAT_ACTIVITY_TYPE (src-tauri/src/chat_continuity.rs
// owns the native object). Its userInfo is this payload and nothing else:
//
//   { v: 1, computer, kind: "member" | "group", chat, message?, computerName? }
//
// `computer` is this computer's phone-pairing id (GET /api/mobile/status),
// `chat` the member's or group chat's id, `message` the turn being read: a
// member turn's request id, a group message's id, the same ids the phone
// receives from `conversation` and `group.conversation`. Ids and the
// computer's name; never a prompt or a reply. Squad for iPhone builds and
// reads the same payload (SquadMobileCore/Handoff.swift); the cases in
// scripts/check-chat-continuity.mjs are the ones its tests use.
//
// "Handoff" elsewhere in this app means one member passing work to another
// (src/lib/handoffs.js), so this module says "continuity".

import { isGroupChat } from "./group-chats.js";
import { currentOwnership } from "./ownership-client.js";

export const CHAT_ACTIVITY_TYPE = "ai.autohand.squad.chat";
export const CHAT_CONTINUITY_VERSION = 1;
/** Where the native shell sends an arriving chat; the app resolves it. */
export const CONTINUE_ROUTE = "/continue";
const NAME_LIMIT = 100;
const KINDS = ["member", "group"];

/** 1 to 200 printable ASCII characters, no space: what Squad's ids are made of. */
export function isContinuityId(value) {
  return typeof value === "string" && /^[\x21-\x7e]{1,200}$/.test(value);
}

function cleanName(value) {
  if (typeof value !== "string") return "";
  const name = value.replace(/\p{Cc}/gu, "").trim();
  return name && [...name].length <= NAME_LIMIT ? name : "";
}

/** The payload for a chat, or null when it has no usable ids. */
export function chatContinuityPayload({ computerId, computerName = "", kind, chatId, messageId = "" } = {}) {
  if (!isContinuityId(computerId) || !isContinuityId(chatId) || !KINDS.includes(kind)) return null;
  const name = cleanName(computerName);
  return {
    v: CHAT_CONTINUITY_VERSION,
    computer: computerId,
    kind,
    chat: chatId,
    ...(isContinuityId(messageId) ? { message: messageId } : {}),
    ...(name ? { computerName: name } : {}),
  };
}

/**
 * Reads another device's payload. Anything that is not exactly a version 1
 * chat is refused whole; an unusable message id or name is dropped and the
 * chat still opens; unknown extra keys are ignored.
 */
export function parseChatContinuity(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  if (input.v !== CHAT_CONTINUITY_VERSION) return null;
  if (typeof input.computer !== "string" || typeof input.chat !== "string") return null;
  return chatContinuityPayload({ computerId: input.computer, computerName: input.computerName, kind: input.kind, chatId: input.chat, messageId: input.message });
}

/**
 * `/continue?v=1&computer=…&kind=…&chat=…[&turn=…][&computerName=…]`. The
 * message travels as `turn`, not `message`: the app already reads `message`
 * on any route as "scroll to this row" and would use it up on this one.
 */
export function continuityRoute(payload) {
  const parsed = parseChatContinuity(payload);
  if (!parsed) return "";
  const params = new URLSearchParams({ v: String(parsed.v), computer: parsed.computer, kind: parsed.kind, chat: parsed.chat });
  if (parsed.message) params.set("turn", parsed.message);
  if (parsed.computerName) params.set("computerName", parsed.computerName);
  return `${CONTINUE_ROUTE}?${params}`;
}

export function isContinueRoute(route) {
  return String(route || "").split("?")[0] === CONTINUE_ROUTE;
}

/** The payload a `/continue` route carries, or null. */
export function continuityFromRoute(route) {
  if (!isContinueRoute(route)) return null;
  const params = new URLSearchParams(String(route).split("?")[1] || "");
  for (const key of ["v", "computer", "kind", "chat", "turn", "computerName"]) {
    if (params.getAll(key).length > 1) return null;
  }
  if (params.get("v") !== String(CHAT_CONTINUITY_VERSION)) return null;
  return parseChatContinuity({
    v: CHAT_CONTINUITY_VERSION,
    computer: params.get("computer"),
    kind: params.get("kind"),
    chat: params.get("chat"),
    message: params.get("turn") ?? undefined,
    computerName: params.get("computerName") ?? undefined,
  });
}

/**
 * The turn id the phone knows a direct message by: its request id. Messages
 * this window sent are `<request id>-u` (yours) and `<request id>-a` (the
 * reply); ones saved before request ids were kept fall back to that shape.
 */
export function turnIdForMessage(message) {
  if (!message || typeof message !== "object") return "";
  if (typeof message.requestId === "string" && message.requestId) return message.requestId;
  return String(message.id || "").replace(/-[ua]$/, "");
}

/**
 * The ids a continued message may be drawn under in this window
 * (`data-message-id`), most likely first: the id itself (a group message),
 * then the member turn's question and reply.
 */
export function messageElementIds(messageId, messages = []) {
  if (!isContinuityId(messageId)) return [];
  const ids = [messageId];
  const turn = (Array.isArray(messages) ? messages : []).filter((message) => message?.requestId === messageId);
  for (const role of ["user", "agent"]) {
    for (const message of turn) if (message.role === role && message.id) ids.push(String(message.id));
  }
  for (const message of turn) if (message.id) ids.push(String(message.id));
  ids.push(`${messageId}-u`, `${messageId}-a`);
  return [...new Set(ids)];
}

/**
 * The chat a route shows, if it is one the phone has too: a member's direct
 * chat or a group chat. Channels are not on the phone, so they have none.
 * → { kind, chatId, title } | null
 */
export function activeChatForRoute(route, { agents = [], channels = [], activeAgentId = "" } = {}) {
  const [path, query = ""] = String(route || "").split("?");
  if (path === "/conversations/new") {
    const id = new URLSearchParams(query).get("member") || activeAgentId || "";
    const member = agents.find((agent) => agent?.id === id && !agent.removed);
    return member && isContinuityId(member.id) ? { kind: "member", chatId: member.id, title: `Chat with ${member.name || member.id}` } : null;
  }
  const match = path.match(/^\/channels\/([^/?#]+)$/);
  if (match) {
    let id = "";
    try { id = decodeURIComponent(match[1]); } catch { return null; }
    const group = channels.find((channel) => channel?.id === id);
    return group && isGroupChat(group) && isContinuityId(group.id) ? { kind: "group", chatId: group.id, title: group.name || "Group chat" } : null;
  }
  return null;
}

/**
 * The lowest message in view (the one being read). `rows` are the drawn
 * messages top to bottom as { id, top, bottom }; `view` is the scroller's
 * { top, bottom }. With nothing in view, the last row.
 */
export function messageInView(rows = [], view = { top: 0, bottom: 0 }) {
  let found = "";
  for (const row of rows) {
    if (!row?.id) continue;
    if (row.top < view.bottom && row.bottom > view.top) found = row.id;
  }
  return found || rows.filter((row) => row?.id).at(-1)?.id || "";
}

/**
 * Where an arriving chat opens on this computer.
 * → { route, notice }: `route` is "" when no chat can open (stay where the
 * app would otherwise be) and `notice` then says why.
 */
export function continuityDestination(payload, { computerId = "", agents = [], channels = [] } = {}) {
  const chat = parseChatContinuity(payload);
  if (!chat) return { route: "", notice: "" };
  if (chat.computer !== computerId) {
    const place = chat.computerName ? `“${chat.computerName}”` : "another computer";
    return { route: "", notice: `That chat is in Squad on ${place}. Open Squad there to continue it.` };
  }
  if (chat.kind === "member") {
    const member = agents.find((agent) => agent?.id === chat.chat && !agent.removed);
    if (!member) return { route: "", notice: "That member is no longer in this Squad." };
    const params = new URLSearchParams({ member: member.id });
    if (chat.message) params.set("message", chat.message);
    return { route: `/conversations/new?${params}`, notice: "" };
  }
  const group = channels.find((channel) => channel?.id === chat.chat && isGroupChat(channel));
  if (!group) return { route: "", notice: "That group chat is no longer in this Squad." };
  const base = `/channels/${encodeURIComponent(group.id)}`;
  return { route: chat.message ? `${base}?${new URLSearchParams({ message: chat.message })}` : base, notice: "" };
}

/**
 * Tells the Mac shell which chat is on screen. Only Squad's main window on
 * macOS has one; everywhere else this is null and nothing is advertised.
 * `set(null)` stops advertising. Calls coalesce: only the latest is sent.
 */
export function getChatContinuityClient({ userAgent = globalThis.navigator?.userAgent || "", invoke = globalThis.window?.__TAURI_INTERNALS__?.invoke } = {}) {
  if (!/^AutohandSquadDesktop\/[^\s]+ \(macos(?:; [^)]*)?\)$/.test(userAgent) || typeof invoke !== "function") return null;
  const key = (activity) => (activity ? JSON.stringify(activity) : "");
  let desired = "";
  let applied = "";
  let pending = null;
  return {
    set(activity) {
      const payload = activity ? parseChatContinuity(activity) : null;
      const title = payload ? cleanName(activity.title) || "Squad chat" : "";
      desired = key(payload ? { ...payload, title } : null);
      if (pending) return pending;
      pending = (async () => {
        while (desired !== applied) {
          const next = desired;
          const result = await invoke("squad_set_chat_continuity", { activity: next ? JSON.parse(next) : null, contextGeneration: currentOwnership()?.generation || "" });
          if (result?.supported !== true) throw new Error("macOS did not take the chat for Handoff.");
          applied = next;
        }
      })().finally(() => { pending = null; });
      return pending;
    },
  };
}
