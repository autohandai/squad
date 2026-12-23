// Previous chats (ADR-0113).
//
//   GET    /api/members/:id/chats                 { chats: [summary] } newest first
//   POST   /api/members/:id/chats                 put the current conversation away:
//                                                 { messages, startedAt, endedAt, harness, workspace, title }
//                                                 → 201 summary. Captures and forgets the member's harness
//                                                 session ids and closes its warm SDK session, so the next
//                                                 message starts a clean context.
//   GET    /api/members/:id/chats/:chatId         the full record (messages included)
//   POST   /api/members/:id/chats/:chatId/open    bring a chat back: { current? } puts the current
//                                                 conversation away first (same body as POST above), then
//                                                 restores the chosen chat's harness session ids and
//                                                 removes it from the list → { chat, archived }
//                                                 { files: <id> } also undoes a rewind's file changes
//   DELETE /api/members/:id/chats/:chatId         { removed }
//   GET    /api/members/:id/rewind?requestId=     { files } — what rewinding to before that message would do
//                                                 to files the member changed since; null when not known (ADR-0350)
//   POST   /api/members/:id/rewind                { current, requestId, forget: [requestId], files: boolean }
//                                                 keeps the whole chat in the list, forgets the engine session
//                                                 and, when asked, puts the files back → { chat, files }
//   GET    /api/members/:id/recall                { text, counts } — the "Earlier conversations" block
//                                                 the member receives on its next direct-message turn
//   GET    /api/members/:id/transcript            { messages, turns, live } — the member's direct
//                                                 conversation as the bridge saw it (ADR-0163), from its
//                                                 runs; ?since=<iso> leaves out turns of a chat put away,
//                                                 ?limit= newest turns (60), ?name= the member's name
//
// A summary is { id, memberId, title, startedAt, endedAt, createdAt, harness,
// workspace, messageCount, turns, limited, resumable }.
import { randomUUID } from "node:crypto";
import { join } from "node:path";

import { ChatStore, buildChatRecord, validChatId, validMemberId } from "../chats/store.mjs";
import { captureHarnessSessions, restoreHarnessSessions } from "../chats/sessions.mjs";
import { buildRecall, collectRecallSources } from "../chats/recall.mjs";
import { transcriptFromRuns } from "../chats/transcript.mjs";
import { conversationRestoreMessages } from "../../src/lib/shared-conversations.js";
import { messageRequestId } from "../../src/lib/rewind.js";

export const name = "chats";

// A conversation with Work details is a few MB of JSON; the bridge's default
// body limit is 1 MB and refused every real chat with a 413 that the app
// swallowed (ADR-0113, "what was learnt"). The store trims to 4 MB.
const REWIND = /^\/api\/members\/([^/]+)\/rewind$/;
const MAX_BODY_BYTES = 32 * 1024 * 1024;
const LIST = /^\/api\/members\/([^/]+)\/chats$/;
const RECALL = /^\/api\/members\/([^/]+)\/recall$/;
const TRANSCRIPT = /^\/api\/members\/([^/]+)\/transcript$/;
const ONE = /^\/api\/members\/([^/]+)\/chats\/([^/]+)$/;
const OPEN = /^\/api\/members\/([^/]+)\/chats\/([^/]+)\/open$/;

let store = null;
let bridge = null;

export async function init(ctx) {
  bridge = ctx;
  store = new ChatStore({ squadStateDir: ctx.squadStateDir });
}

function agentHomeFor(ctx, memberId) {
  return join(ctx.appStateDir, "agents", memberId);
}

function fail(res, ctx, error) {
  ctx.json(res, error?.status || 400, { success: false, error: error?.message || String(error) });
}

function memberIdFrom(match) {
  const memberId = decodeURIComponent(match[1] || "").toLowerCase();
  if (!validMemberId(memberId)) throw Object.assign(new Error("member id is invalid"), { status: 400 });
  return memberId;
}

function chatIdFrom(match) {
  const chatId = decodeURIComponent(match[2] || "");
  if (!validChatId(chatId)) throw Object.assign(new Error("chat id is invalid"), { status: 400 });
  return chatId;
}

/** Put a conversation away and start the member's next turn from nothing. */
async function archive(ctx, memberId, input, { rewound = false } = {}) {
  const agentHome = agentHomeFor(ctx, memberId);
  const sessions = await captureHarnessSessions(agentHome);
  let closed = 0;
  if (ctx.sdkSessions) closed = await ctx.sdkSessions.reset(memberId, "new conversation").catch(() => 0);
  const record = buildChatRecord(memberId, input, { id: `chat-${randomUUID()}`, sessions, rewound });
  const summary = await store.save(record);
  ctx.logEvent?.(ctx.SEVERITY?.INFO ?? 9, `chat put away for ${memberId}: ${record.turns} turns, ${summary.resumable ? "resumable" : "no session"}`, {
    "event.name": "chat.archived",
    "autohand.member.id": memberId,
    "autohand.chat.id": record.id,
    "autohand.chat.turns": record.turns,
    "autohand.chat.sessions_closed": closed,
  });
  return summary;
}

/**
 * A rewound turn is not quoted back to the member by Dreaming or recipe
 * suggestions; opening the kept chat again makes it an ordinary turn.
 */
function markRewound(ctx, memberId, requestIds, rewound) {
  const ids = new Set((Array.isArray(requestIds) ? requestIds : []).filter((id) => typeof id === "string" && id).slice(0, 400));
  let changed = false;
  for (const run of ids.size ? ctx.runs?.values?.() || [] : []) {
    if (run.agentId !== memberId || !ids.has(run.requestId) || Boolean(run.rewound) === rewound) continue;
    if (rewound) run.rewound = true; else delete run.rewound;
    changed = true;
  }
  if (changed) ctx.persistRuns?.();
}

async function rewind(ctx, memberId, body) {
  const messages = body?.current?.messages;
  if (!Array.isArray(messages) || !messages.some((message) => message?.role === "user")) throw Object.assign(new Error("There is nothing to rewind in this chat."), { status: 400 });
  // Building the record first means a chat that cannot be kept is refused
  // before anything is forgotten or any file is touched.
  buildChatRecord(memberId, body.current, { id: "chat-check" });
  const files = body.files === true ? await ctx.turnFiles.putBack(memberId, { requestId: String(body.requestId || "") }) : null;
  try {
    await ctx.markConversationStarted?.(memberId, body.at);
    const chat = await archive(ctx, memberId, body.current, { rewound: true });
    markRewound(ctx, memberId, body.forget, true);
    return { chat, files };
  } catch (error) {
    if (files?.id) await ctx.turnFiles.putBack(memberId, { id: files.id });
    throw error;
  }
}

export async function handle(req, res, url, ctx) {
  if (!store) return false;
  const context = ctx || bridge;

  // What the member will be told about earlier conversations on its next
  // turn (ADR-0115), so a person can see it rather than guess.
  let match = url.pathname.match(RECALL);
  if (match && req.method === "GET") {
    try {
      const memberId = memberIdFrom(match);
      const sources = await collectRecallSources({ memberId, store, runs: context.runs, readChannelsState: context.readChannelsState, readStatus: () => context.readOptionalJsonFile(join(context.squadStateDir, "web-status.json")) });
      context.json(res, 200, { success: true, data: buildRecall(sources) });
    } catch (error) {
      fail(res, context, error);
    }
    return true;
  }

  // The conversation from the bridge's side (ADR-0163), for a window that
  // did not send the turns: another browser, a phone, a reinstalled app.
  match = url.pathname.match(TRANSCRIPT);
  if (match && req.method === "GET") {
    try {
      const memberId = memberIdFrom(match);
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 60));
      const since = String(url.searchParams.get("since") || "");
      if (since && !Number.isFinite(Date.parse(since))) throw Object.assign(new Error("since must be an ISO time"), { status: 400 });
      const memberName = String(url.searchParams.get("name") || "").slice(0, 80);
      context.json(res, 200, { success: true, data: transcriptFromRuns(context.runs, { memberId, memberName, since, limit }) });
    } catch (error) {
      fail(res, context, error);
    }
    return true;
  }

  match = url.pathname.match(REWIND);
  if (match && ["GET", "POST"].includes(req.method)) {
    let release;
    try {
      const memberId = memberIdFrom(match);
      if (req.method === "GET") {
        context.json(res, 200, { success: true, data: { files: await context.turnFiles.preview(memberId, String(url.searchParams.get("requestId") || "")) } });
        return true;
      }
      const body = await context.readBody(req, MAX_BODY_BYTES);
      release = await context.holdMemberConversation(memberId);
      context.json(res, 200, { success: true, data: await rewind(context, memberId, body) });
    } catch (error) {
      fail(res, context, error);
    } finally { release?.(); }
    return true;
  }

  match = url.pathname.match(OPEN);
  if (match && req.method === "POST") {
    let release;
    try {
      const memberId = memberIdFrom(match);
      const chatId = chatIdFrom(match);
      const body = await context.readBody(req, MAX_BODY_BYTES);
      const chat = await store.get(memberId, chatId);
      if (!chat) throw Object.assign(new Error("that chat is no longer here"), { status: 404 });
      if (!conversationRestoreMessages(chat.messages)) throw Object.assign(new Error("This saved chat contains work details that cannot be reopened safely. It is still saved; no messages or evidence were changed."), { status: 413 });
      release = await context.holdMemberConversation(memberId);
      // Undoing a rewind: the files first, so a failure leaves the chat as it is.
      const files = typeof body?.files === "string" && body.files ? await context.turnFiles.putBack(memberId, { id: body.files }) : null;
      let archived = null;
      if (body?.current && Array.isArray(body.current.messages) && body.current.messages.some((message) => message?.role === "user")) {
        archived = await archive(context, memberId, body.current);
      } else {
        // Nothing worth keeping, but the engine must still forget the
        // current session before it is handed the archived one.
        await captureHarnessSessions(agentHomeFor(context, memberId));
        if (context.sdkSessions) await context.sdkSessions.reset(memberId, "previous chat opened").catch(() => 0);
      }
      const restored = await restoreHarnessSessions(agentHomeFor(context, memberId), chat.sessions);
      // Before the saved copy goes: whatever fails, the chat is still somewhere.
      await context.markConversationStarted?.(memberId);
      await store.remove(memberId, chatId);
      if (chat.rewound) markRewound(context, memberId, chat.messages.map(messageRequestId), false);
      context.logEvent?.(context.SEVERITY?.INFO ?? 9, `chat reopened for ${memberId}: ${chat.title}`, {
        "event.name": "chat.reopened",
        "autohand.member.id": memberId,
        "autohand.chat.id": chatId,
        "autohand.chat.sessions_restored": restored,
      });
      context.json(res, 200, { success: true, data: { chat, archived, sessionsRestored: restored, ...(files ? { files } : {}) } });
    } catch (error) {
      fail(res, context, error);
    } finally { release?.(); }
    return true;
  }

  match = url.pathname.match(ONE);
  if (match && req.method === "GET") {
    try {
      const chat = await store.get(memberIdFrom(match), chatIdFrom(match));
      if (!chat) throw Object.assign(new Error("that chat is no longer here"), { status: 404 });
      context.json(res, 200, { success: true, data: chat });
    } catch (error) {
      fail(res, context, error);
    }
    return true;
  }
  if (match && req.method === "DELETE") {
    try {
      const removed = await store.remove(memberIdFrom(match), chatIdFrom(match));
      context.json(res, 200, { success: true, data: { removed } });
    } catch (error) {
      fail(res, context, error);
    }
    return true;
  }

  match = url.pathname.match(LIST);
  if (match && req.method === "GET") {
    try {
      context.json(res, 200, { success: true, data: { chats: await store.list(memberIdFrom(match)) } });
    } catch (error) {
      fail(res, context, error);
    }
    return true;
  }
  if (match && req.method === "POST") {
    let release;
    try {
      const memberId = memberIdFrom(match);
      const body = await context.readBody(req, MAX_BODY_BYTES);
      release = await context.holdMemberConversation(memberId);
      context.json(res, 201, { success: true, data: await archive(context, memberId, body) });
    } catch (error) {
      fail(res, context, error);
    } finally { release?.(); }
    return true;
  }
  return false;
}
