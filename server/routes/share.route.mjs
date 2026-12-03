// Share to Squad on the Mac (ADR-0323). The share extension and the
// "Send to Squad member" service run outside the webview, on this Mac, and
// reach the bridge over loopback the way the MCP client does: they read the
// public ownership context and send its generation (`x-squad-context`). No
// account token leaves the bridge. Two endpoints:
//
//   GET  /api/share/targets            members and group chats, newest first
//   POST /api/share {kind,id,text,requestId}
//
// Sending goes through the phone host's adapter, so a share is the same
// message a phone sends: a member's durable queue (one request id, one
// message) or a group's responder rules (squad-mobile ADR-0036).
import { hostname } from 'node:os';
import { z } from 'zod';
import { createMobileAdapter, phoneAvatar } from '../mobile/adapter.mjs';
import { createBridgeClient, createTools } from '../control-plane/runtime.mjs';
import { isGroupChat } from '../../src/lib/group-chats.js';

export const name = 'share';
/** The extension's device id in queue request ids: `mobile_mac-share_<uuid>`. */
export const SHARE_DEVICE = 'mac-share';
export const SHARE_TEXT_LIMIT = 20_000;
/** Uploaded pictures travel inline only when small; larger ones show initials. */
export const SHARE_PICTURE_BYTES = 64 * 1024;

const sendInput = z.object({
  kind: z.enum(['member', 'group']),
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
  text: z.string().trim().min(1).max(SHARE_TEXT_LIMIT),
  requestId: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
}).strict();

/**
 * The list the share sheet shows: newest activity first, then by name, as
 * the phone's share extension orders it. `pictures` maps a member id to its
 * uploaded picture (a data URL).
 */
export function shareTargets(snapshot, pictures = new Map()) {
  const at = value => { const time = Date.parse(value || ''); return Number.isFinite(time) ? time : null; };
  const members = (snapshot?.members || []).map(member => {
    const picture = pictures.get(member.id) || '';
    const avatar = String(member.avatar || '').startsWith('/avatars/') ? member.avatar
      : picture && Buffer.byteLength(picture) <= SHARE_PICTURE_BYTES ? picture : '';
    return { kind: 'member', id: member.id, name: member.name || member.id, detail: member.role || '',
      activityAt: member.lastMessageAt || null, ...(avatar ? { avatar } : {}),
      ...(member.executionMode === 'remoteComputer' ? { remote: true } : {}) };
  });
  const groups = (snapshot?.groups || []).map(group => ({ kind: 'group', id: group.id, name: group.name || group.id,
    detail: group.memberIDs?.length === 1 ? '1 member' : `${group.memberIDs?.length || 0} members`,
    activityAt: group.lastMessageAt || group.createdAt || null }));
  return [...members, ...groups].sort((a, b) => {
    const x = at(a.activityAt), y = at(b.activityAt);
    if (x !== null && y !== null && x !== y) return y - x;
    if (x !== null && y === null) return -1;
    if (x === null && y !== null) return 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }) || `${a.kind}:${a.id}`.localeCompare(`${b.kind}:${b.id}`);
  });
}

/** The adapter speaks to a phone; a share comes from this Mac. */
export function shareFailure(message) {
  const text = String(message || '');
  if (/runs on another computer/i.test(text)) return 'This member runs on another computer. Send it from Squad on that computer.';
  return text || 'Squad could not send this.';
}

/**
 * Receipts by request id, so a Send retried after a lost answer is not
 * posted twice. A member's queue already dedupes by request id; a group post
 * does not, so the route keeps the last answers in memory. A bridge restart
 * forgets them.
 */
const receipts = new Map();
const RECEIPTS_KEPT = 200;
function rememberReceipt(requestId, key, value) {
  receipts.delete(requestId); receipts.set(requestId, { key, value });
  while (receipts.size > RECEIPTS_KEPT) receipts.delete(receipts.keys().next().value);
}
function receiptFor(requestId, key) {
  const saved = receipts.get(requestId);
  if (!saved) return null;
  if (saved.key !== key) throw Object.assign(new Error('This share was already sent with different text.'), { status: 409 });
  return saved.value;
}

// Both clients are bound to the signed-in Squad. After a switch they throw
// `context_changed` once; the route starts a fresh one and tries again.
let adapter = null, reader = null;
const adapterFor = ctx => (adapter ||= createMobileAdapter({ origin: ctx.ownedBrokerOrigin, computerID: 'this-mac', version: ctx.packageMetadata?.version || '0.0.0', rootDir: ctx.rootDir || '' }));
const readerFor = ctx => (reader ||= (() => { const bridge = createBridgeClient(ctx.ownedBrokerOrigin); return { bridge, tools: createTools(bridge) }; })());
async function again(reset, work) {
  try { return await work(); }
  catch (error) { if (error?.code !== 'context_changed') throw error; reset(); return work(); }
}

/**
 * What the share sheet needs and nothing more. The phone's snapshot also
 * asks every member's engine and model routing: 3.9 s warm for two members
 * (check-mac-share, first version), too long for a sheet to wait on.
 */
async function listShareTargets(ctx) {
  const { bridge, tools } = readerFor(ctx);
  const [{ members }, channels, remotes] = await Promise.all([tools.list_members(), bridge.get('/api/channels').catch(() => null), bridge.get('/api/remote/members').catch(() => [])]);
  const remoteIds = new Set((Array.isArray(remotes) ? remotes : remotes?.members || []).map(row => row.memberId));
  const lastTurns = new Map(await Promise.all(members.map(async row => {
    const last = ((await tools.get_conversation({ member_id: row.id, limit: 1 }).catch(() => null))?.messages || []).at(-1);
    return [row.id, last ? last.completedAt || last.startedAt || null : null];
  })));
  const avatarOf = id => channels?.agentChannelAccess?.[id]?.agent?.avatar || '';
  const pictures = new Map(members.filter(row => /^data:image\//.test(avatarOf(row.id))).map(row => [row.id, avatarOf(row.id)]));
  const messages = channels?.messages || [];
  const snapshot = {
    members: members.map(row => ({ id: row.id, name: row.name || row.id, role: row.role || '', avatar: phoneAvatar(avatarOf(row.id)),
      lastMessageAt: lastTurns.get(row.id) || null, ...(remoteIds.has(row.id) ? { executionMode: 'remoteComputer' } : {}) })),
    groups: (channels?.channels || []).filter(isGroupChat).map(group => ({ id: group.id, name: group.name, memberIDs: [...(group.memberIds || [])], createdAt: group.createdAt || '',
      lastMessageAt: messages.filter(message => message?.channelId === group.id && message.body).map(message => String(message.createdAt || '')).sort().at(-1) || null })),
  };
  return { computerName: hostname(), targets: shareTargets(snapshot, pictures) };
}

export async function handle(req, res, url, ctx) {
  if (url.pathname === '/api/share/targets' && req.method === 'GET') {
    try {
      ctx.json(res, 200, { success: true, data: await again(() => { reader = null; }, () => listShareTargets(ctx)) });
    } catch (error) {
      ctx.json(res, 503, { success: false, error: shareFailure(error?.message) });
    }
    return true;
  }
  if (url.pathname === '/api/share' && req.method === 'POST') {
    let input;
    try { input = sendInput.parse(await ctx.readBody(req)); }
    catch (error) {
      const tooLong = error?.issues?.some?.(issue => issue.path?.[0] === 'text' && issue.code === 'too_big');
      ctx.json(res, 400, { success: false, error: tooLong ? 'This is too long for one message.' : 'Squad could not read this share.' });
      return true;
    }
    const key = `${input.kind}:${input.id}\n${input.text}`;
    const requestId = input.requestId.toLowerCase();
    try {
      const saved = receiptFor(requestId, key);
      if (saved) { ctx.json(res, 200, { success: true, data: saved }); return true; }
      const command = input.kind === 'member' ? 'message' : 'group.message';
      const parameters = input.kind === 'member' ? { memberID: input.id, text: input.text } : { groupID: input.id, text: input.text };
      const result = await again(() => { adapter = null; }, () => adapterFor(ctx).execute(command, parameters, { deviceID: SHARE_DEVICE, requestID: requestId }));
      const data = { messageId: result.messageID, ...(result.deliveries ? { deliveries: result.deliveries } : { status: result.status }) };
      rememberReceipt(requestId, key, data);
      ctx.json(res, 200, { success: true, data });
    } catch (error) {
      ctx.json(res, error?.status === 409 ? 409 : 422, { success: false, error: shareFailure(error?.message) });
    }
    return true;
  }
  return false;
}
