import { createPhoneOffers, withoutAsks } from './offers.mjs';
import { memberVoices, voiceById } from '../../src/lib/member-voice.js';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { createBridgeClient, createTools } from '../control-plane/runtime.mjs';
import { effortLevelsFor, harnessLabel, harnessTakesModel, normalizeHarnessAssignment, readinessLabel } from '../../src/lib/harness.js';
import { birdFromAvatar } from '../../src/lib/bird-cast.js';
import { engineInUse, normalizeModelRouting } from '../../src/lib/model-routing.js';
import { isGroupChat } from '../../src/lib/group-chats.js';
import { PROFILE_LIMITS, personalityFromFile } from '../../src/lib/member-shaping.js';
import { needsResponderPick, resolveMentions, resolveResponderRecipients } from '../../src/lib/channel-responders.js';
import { changeCard, PERMISSION_DECISIONS, permissionCard, permissionOutcome, scheduleCard, teamCard } from './cards.mjs';
import { createPhoneMarketplace } from './marketplace.mjs';
import { memberActivity } from '../member-activity.mjs';
import { jobTurns, latestJobResults, phoneJob, scheduleFromPhone } from './jobs.mjs';
import { phoneHistory } from './history.mjs';
import { withPhoneWords } from '../memory/owner-turn.mjs';
import { FILES_PER_MESSAGE, LIMITS as ATTACHMENT_LIMITS, createUploadStore } from './uploads.mjs';
import { ATTACHMENT_ID, attachmentOnlyPrompt } from '../../src/lib/attachments.js';

const AVATAR_BYTES = 512 * 1024;
const PICTURE = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/;
/** An uploaded picture travels as a key; its bytes only through `avatar`. */
const pictureKey = avatar => `picture:${createHash('sha256').update(avatar).digest('hex').slice(0, 24)}`;
export function phoneAvatar(avatar) {
  const value = String(avatar || '');
  if (birdFromAvatar(value)) return `/avatars/birds/${birdFromAvatar(value)}.webp`;
  return PICTURE.test(value) ? pictureKey(value) : '';
}
const groupID = z.object({ groupID: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/) });
const messageStatus = status => status === 'loading' || status === 'queued' || status === 'running' ? 'loading' : status === 'error' || status === 'failed' ? 'error' : 'complete';
/** What the phone shows of a stored attachment: never a path on this computer. */
const phoneAttachment = file => ({ id: String(file.id), name: String(file.name || 'file').slice(0, 180), mime: String(file.mime || ''), kind: file.kind === 'image' ? 'image' : 'file', size: Number(file.size) || 0 });
const phoneAttachments = list => (Array.isArray(list) ? list : []).filter(file => ATTACHMENT_ID.test(file?.id || '')).slice(0, 20).map(phoneAttachment);
/** `message` and `group.message` take text, attachments or both (Squad ADR-0325). */
const withAttachments = schema => schema.extend({ text: z.string().trim().max(20000).default(''), attachments: z.array(z.string().regex(ATTACHMENT_ID)).max(FILES_PER_MESSAGE).optional() }).strict()
  .refine(input => input.text.length > 0 || input.attachments?.length, { message: 'Write a message or attach a file.' });
const clip = (text, limit) => { const value = String(text || '').replace(/\s+/g, ' ').trim(); return value.length > limit ? `${value.slice(0, limit - 1)}…` : value; };

// The zone a job runs in when the phone sends none: this computer's.
const macTimeZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
const memberID = z.object({ memberID: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/) });
/** What the phone shows and edits of a member's profile (contract 0.10; 0.11
 * adds the avatar, personality and skill ids the phone edits, ADR-0281). */
function phoneProfile(id, profile, context, avatar = '') {
  const skills = (Array.isArray(profile?.skills) ? profile.skills : []).map(skill => typeof skill === 'string' ? skill : skill?.name || skill?.id || '').filter(Boolean).slice(0, 40);
  const skillIDs = (Array.isArray(profile?.skills) ? profile.skills : []).map(skill => typeof skill === 'string' ? skill : skill?.id || '').filter(Boolean).slice(0, 32);
  return {
    avatar: phoneAvatar(avatar), skillIDs, maxSkills: 32,
    memberID: id, revision: Number(profile?.revision) || 0,
    name: String(profile?.name || ''), role: String(profile?.role || ''),
    description: String(profile?.description || ''), instructions: String(profile?.instructions || ''),
    personality: personalityFromFile(profile?.personality).slice(0, PROFILE_LIMITS.personality * 2), skills, workspace: String(profile?.workspace || ''),
    harness: harnessLabel(profile?.harness?.id || 'autohand'), voice: voiceById(profile?.voice)?.id || '',
    limits: { name: PROFILE_LIMITS.name, role: PROFILE_LIMITS.role, description: PROFILE_LIMITS.description, instructions: PROFILE_LIMITS.instructions, personality: PROFILE_LIMITS.personality },
    canEdit: Boolean(context?.canWrite),
  };
}
/** The phone uses the same roster, transcripts and durable queue as MCP/CLI. */
export function createMobileAdapter({ brokerHeaders = () => ({}), readHistory, preferences = () => ({ confirmPhoneAdds: true }), origin, computerID, version, computerName = hostname(), artifacts, assignTask, announcements, rootDir = '', cards = null, emit = () => {}, activity = memberActivity, activityPush = () => null, directory = '', enqueue = null, log = message => console.warn(message) }) {
  let directFailed = false;
  const bridge = createBridgeClient(origin, { headers: brokerHeaders() }), tools = createTools(bridge);
  // Photos and files from the phone, kept in the desktop's attachment store
  // (Squad ADR-0325): the same file a member gets from the desktop's composer.
  const uploads = directory ? createUploadStore({ directory, store: (bytes, name, mime) => bridge.upload('/api/attachments', bytes, mime, { 'x-file-name': encodeURIComponent(name) }) }) : null;
  /** The phone's own uploads named by a message, as the references a queue item or run carries. */
  async function attached(deviceID, ids = []) {
    if (!ids.length) return [];
    if (!uploads) throw Error('This action is unavailable from a phone.');
    return (await uploads.owned(deviceID, [...new Set(ids)])).map(file => ({ id: file.id, name: file.name, mime: file.mime, kind: file.kind, size: file.size }));
  }
  // The marketplace (contract 0.5, ADR-0256): reads through this computer,
  // an Add the Squad window carries out.
  const marketplace = createPhoneMarketplace({ bridge, cards, emit, confirmOnComputer: () => preferences().confirmPhoneAdds !== false,
    // The member record the desktop's Publish dialog starts from (ADR-0290).
    memberRecord: async id => { await member(id); return (await bridge.get('/api/channels'))?.agentChannelAccess?.[id]?.agent || null; },
    canWrite: async () => { const context = await bridge.get('/api/ownership/context'); return Boolean(context?.canWrite) && context.state === 'ready'; } });
  // The 256 px renders the menu bar reads (scripts/build-bird-cast.mjs);
  // the installed app serves dist/, a checkout also has public/.
  const birdDirs = rootDir ? [join(rootDir, 'dist', 'avatars', 'birds', '256'), join(rootDir, 'public', 'avatars', 'birds', '256')] : [];
  const avatarOf = (channels, status, id) => channels?.agentChannelAccess?.[id]?.agent?.avatar || (status?.members || []).find(row => row?.id === id)?.avatar || '';
  const currentAvatar = async id => avatarOf(await bridge.get('/api/channels').catch(() => null), await bridge.get('/api/status/snapshot').catch(() => null), id);
  const groupsOf = state => (state?.channels || []).filter(isGroupChat);
  function groupMessages(state, id) {
    return (state?.messages || []).filter(message => message?.channelId === id && message.body)
      .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  }
  async function birdFile(bird) {
    for (const directory of birdDirs) {
      const data = await readFile(join(directory, `${bird}.webp`)).catch(() => null);
      if (data) return data;
    }
    return null;
  }
  async function cardsFor(memberId, memberName, messages) {
    if (!cards) return new Map();
    const [pending, proposals] = await Promise.all([
      bridge.get(`/api/chat/permissions?agentId=${encodeURIComponent(memberId)}`).then(data => data?.pending || []).catch(() => []),
      bridge.get(`/api/routines/proposals?memberId=${encodeURIComponent(memberId)}`).then(data => data?.proposals || []).catch(() => []),
    ]);
    const byTurn = new Map(), add = (turn, card) => byTurn.set(turn, [...(byTurn.get(turn) || []), card]);
    const runToTurn = new Map(messages.filter(message => message.role === 'agent' && message.runId).map(message => [message.runId, message.requestId]));
    const live = new Set();
    for (const request of pending) {
      const turn = runToTurn.get(request.runId);
      if (!turn) continue;
      const id = `permission:${request.requestId}`;
      live.add(id);
      const entry = cards.get(id);
      if (!entry) await cards.set(id, { kind: 'permission', state: 'seen', runId: request.runId, memberId, title: `${memberName} asks to use ${request.tool}`, detail: request.description });
      add(turn, permissionCard(request, entry, memberName));
    }
    // Asked earlier, gone from the live list: answered or the turn ended.
    for (const entry of cards.entries()) {
      if (entry.kind !== 'permission' || entry.memberId !== memberId || live.has(entry.id) || !runToTurn.has(entry.runId)) continue;
      const settled = entry.state === 'seen' ? { ...entry, state: 'expired', result: 'No longer waiting: answered on the computer, or the reply ended.' } : entry;
      add(runToTurn.get(entry.runId), permissionCard({ requestId: entry.id.slice('permission:'.length), tool: '', description: entry.detail }, settled, memberName));
    }
    const turns = new Set(messages.map(message => message.requestId));
    for (const proposal of proposals) if (proposal.requestId && turns.has(proposal.requestId) && proposal.status !== 'failed') add(proposal.requestId, scheduleCard(proposal));
    for (const message of messages) {
      if (message.role !== 'agent' || !message.teamProposal?.id || !message.runId) continue;
      add(message.requestId, teamCard(message.runId, message.teamProposal, cards.teamEntry(message.teamProposal.id), memberName));
    }
    return byTurn;
  }
  // An app to connect or a folder to allow, asked in a chat (contract 0.21, ADR-0367).
  const offers = cards && enqueue ? createPhoneOffers({ bridge, cards, emit, member: id => member(id), requireWritable: () => requireWritable(), requireLocalExecution: id => requireLocalExecution(id),
    // The desktop sends these same words as the person. No typed words: they teach no dream.
    sendOn: async (id, text, cardID) => {
      const recipient = await member(id);
      return enqueue(id, { text, typedBy: 'person', workspace: recipient.lastWorkspace, clientRequestId: `phone_offer_${cardID.replace(':', '_')}` });
    } }) : null;
  offers?.onRequest(async (id, turn) => (await tools.get_conversation({ member_id: id, limit: 60 })).messages.find(row => row.role === 'user' && (row.requestId === turn || row.id === turn))?.body || '');
  // The phone's Inbox (contract 0.6, ADR-0263): decisions waiting on the
  // person across every member, each as the same card the chat shows so it
  // can be answered in place, and replies that stopped in the last two days.
  // Unread replies are worked out on the phone from what it has opened.
  const STOPPED_WINDOW_MS = 48 * 3600_000;
  async function inbox() {
    const [{ members }, pending, asked, proposals, runs, changes] = await Promise.all([
      tools.list_members(),
      bridge.get('/api/chat/permissions').then(data => data?.pending || []).catch(() => []),
      bridge.get('/api/chat/questions').then(data => data?.pending || []).catch(() => []),
      bridge.get('/api/routines/proposals').then(data => data?.proposals || []).catch(() => []),
      bridge.get('/api/runs').catch(() => []),
      bridge.get('/api/member-requests').then(data => data?.requests || []).catch(() => []),
    ]);
    const names = new Map(members.map(row => [row.id, row.name]));
    const decisions = [];
    for (const request of pending) {
      const memberName = names.get(request.agentId);
      if (!memberName) continue;
      const id = `permission:${request.requestId}`;
      let entry = cards.get(id);
      if (!entry) entry = await cards.set(id, { kind: 'permission', state: 'seen', runId: request.runId, memberId: request.agentId, title: `${memberName} asks to use ${request.tool}`, detail: request.description });
      decisions.push({ memberID: request.agentId, memberName, at: request.createdAt || request.requestedAt || '', card: permissionCard(request, entry, memberName) });
    }
    for (const proposal of proposals) {
      if (proposal.status !== 'proposed' || !names.has(proposal.memberId)) continue;
      decisions.push({ memberID: proposal.memberId, memberName: names.get(proposal.memberId), at: proposal.createdAt || '', card: scheduleCard(proposal) });
    }
    for (const request of changes) {
      if (!names.has(request.memberId)) continue;
      decisions.push({ memberID: request.memberId, memberName: names.get(request.memberId), at: request.createdAt || '', card: changeCard(request) });
    }
    const now = Date.now(), seen = new Set(), stopped = [];
    for (const run of Array.isArray(runs) ? runs : runs?.runs || []) {
      if (!['failed', 'stopped', 'blocked', 'error'].includes(run.status) || !names.has(run.agentId)) continue;
      const at = run.finishedAt || run.updatedAt || run.startedAt || '';
      if (at && now - Date.parse(at) > STOPPED_WINDOW_MS) continue;
      // One row per member and question: asking again after a failure is one thing to look at.
      const key = `${run.agentId}\n${String(run.title || run.prompt || '').slice(0, 120)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      stopped.push({ memberID: run.agentId, memberName: names.get(run.agentId), title: String(run.title || 'A reply').slice(0, 160), status: run.status === 'error' ? 'failed' : run.status,
        reason: String(run.error || run.reason || '').slice(0, 300), at });
      if (stopped.length >= 20) break;
    }
    // What members asked the person with squad_ask and still wait on
    // (contract 0.20, ADR-0330): answered with `question.answer`.
    const questions = asked.filter(row => names.has(row.agentId)).map(row => ({ id: row.requestId, memberID: row.agentId, memberName: names.get(row.agentId),
      question: clip(row.question, 600), options: (row.options || []).map(option => clip(option, 80)), at: row.createdAt || '' }))
      .sort((a, b) => String(a.at).localeCompare(String(b.at)));
    return { decisions: decisions.sort((a, b) => String(b.at).localeCompare(String(a.at))), stopped, questions };
  }
  async function decide(cardID, action) {
    if (offers?.handles(cardID)) return offers.decide(cardID, action);
    const [kind, ...rest] = String(cardID).split(':');
    if (kind === 'permission') {
      const requestId = rest.join(':'), entry = cards.get(cardID), memberName = entry?.title?.split(' asks to use ')[0] || 'The member';
      if (entry && entry.state !== 'seen') return permissionCard({ requestId }, entry, memberName);
      if (!PERMISSION_DECISIONS.includes(action)) throw Error('Choose Allow once, Allow for this reply or Deny.');
      try { await bridge.post('/api/chat/permission', { requestId, decision: action }); }
      catch (failure) {
        const expired = await cards.set(cardID, { kind: 'permission', ...entry, state: 'expired', result: `No longer waiting: ${failure.message}` });
        return permissionCard({ requestId }, expired, memberName);
      }
      return permissionCard({ requestId }, await cards.set(cardID, { kind: 'permission', ...entry, ...permissionOutcome(action), decidedAt: new Date().toISOString(), source: 'phone' }), memberName);
    }
    if (kind === 'change') {
      const id = rest.join(':'), entry = cards.get(cardID);
      if (entry) return changeCard({ id }, entry);
      if (!['allow', 'deny'].includes(action)) throw Error('Choose Allow once or Deny.');
      const request = ((await bridge.get('/api/member-requests')).requests || []).find(item => item.id === id);
      const keep = outcome => cards.set(cardID, { kind: 'change', memberId: request?.memberId || '', ...(request ? { title: changeCard(request).title, detail: changeCard(request).detail } : {}), ...outcome, decidedAt: new Date().toISOString(), source: 'phone' });
      if (!request) return changeCard({ id }, await keep({ state: 'expired', result: 'No longer waiting: answered on the computer, or too old.' }));
      try { await bridge.post(`/api/member-requests/${encodeURIComponent(id)}/${action}`, {}); }
      catch (failure) { return changeCard({ id }, await keep({ state: failure.status === 410 ? 'expired' : 'failed', result: failure.message })); }
      return changeCard({ id }, await keep(action === 'allow' ? { state: 'done', result: 'Allowed once' } : { state: 'declined', result: 'Denied' }));
    }
    if (kind === 'schedule') {
      const id = rest.join(':');
      if (!['confirm', 'decline'].includes(action)) throw Error('Choose Create routine or Not now.');
      const find = async () => ((await bridge.get('/api/routines/proposals')).proposals || []).find(proposal => proposal.id === id);
      const current = await find();
      if (!current) throw Error('This automation proposal is no longer on the computer.');
      if (current.status !== 'proposed') return scheduleCard(current);
      try { return scheduleCard((await bridge.post(`/api/routines/proposals/${encodeURIComponent(id)}/${action}`, {})).proposal); }
      catch (failure) {
        const after = await find();
        if (after && after.status !== 'proposed') return scheduleCard(after);
        return { ...scheduleCard(after || current), state: 'failed', actions: [], result: failure.message };
      }
    }
    if (kind === 'team' && rest.length >= 2) {
      const receiptId = rest.at(-1), runId = rest.slice(0, -1).join(':');
      if (!['create', 'dismiss'].includes(action)) throw Error('Choose Create team or Not now.');
      const run = await bridge.get(`/api/runs/${encodeURIComponent(runId)}`).catch(() => null);
      const receipt = (run?.channelActions || []).find(item => item?.type === 'team' && item.id === receiptId && item.proposal);
      if (!receipt) throw Error('This team proposal is no longer on the computer.');
      const memberName = (await member(run.agentId).catch(() => null))?.name || 'The member';
      const entry = cards.teamEntry(receiptId);
      if (entry?.state) return teamCard(runId, receipt, entry, memberName);
      const next = await cards.set(cardID, { kind: 'team', receiptId, runId, memberId: run.agentId, workspace: receipt.workspace || run.workspace || '', proposal: receipt.proposal,
        action, state: action === 'create' ? 'requested' : 'declined', desktopApplied: false, decidedAt: new Date().toISOString(), source: 'phone' });
      emit('mobile.decisions.changed');
      return teamCard(runId, receipt, next, memberName);
    }
    throw Error('This card is no longer on the computer.');
  }
  async function member(id) {
    const { members } = await tools.list_members(), found = members.find(row => row.id === id);
    if (!found) throw Error('This member is no longer in this Squad.');
    return found;
  }
  async function requireWritable() {
    const context = await bridge.get('/api/ownership/context');
    if (!context.canWrite || context.state !== 'ready') throw Error('This Squad is read-only. Choose an authorized Squad on your computer to change scheduled jobs.');
  }
  async function requireLocalExecution(id) {
    const remotes = await bridge.get('/api/remote/members');
    if ((Array.isArray(remotes) ? remotes : remotes?.members || []).some(row => row.memberId === id)) {
      throw Error('This member runs on another computer. Pair that computer to send work there from your phone.');
    }
  }
  // Which engine answers for a member right now (ADR-0222): the saved primary,
  // and while it cools down after a failure, or isn't ready on this computer
  // at all (ADR-0291), the first fallback that can answer. The same route
  // keys, health and readiness the desktop's chat header reads.
  const harnessCatalog = async () => (await bridge.get('/api/harnesses').catch(() => null))?.harnesses || [];
  // The snapshot's engine lines read the catalog through a 30-second cache,
  // refreshed in the background once stale (ADR-0320): /api/harnesses
  // detects every engine and took 0.5 s idle and 7.9 s on a busy computer,
  // inside every phone snapshot. The runtime pages still ask afresh.
  const CATALOG_MS = 30_000;
  let catalog = null, catalogAt = 0, catalogRefresh = null;
  const refreshCatalog = () => catalogRefresh ||= harnessCatalog().then(list => { catalog = list; catalogAt = Date.now(); return list; }).finally(() => { catalogRefresh = null; });
  async function cachedCatalog() {
    if (!catalog) return refreshCatalog();
    if (Date.now() - catalogAt > CATALOG_MS) void refreshCatalog().catch(() => {});
    return catalog;
  }
  function phoneEngineStatus(using) {
    const status = { primary: using.primaryLabel };
    if (!using.fallback) return status;
    return { ...status, inUse: using.route ? using.label : null, ...(using.route && using.model ? { inUseModel: using.model } : {}), fallback: true,
      reason: String(using.reason || ''), ...(using.retryAt ? { retryAt: new Date(Number(using.retryAt)).toISOString() } : {}) };
  }
  async function engineStatus(id, agent, harnesses) {
    if (!agent?.harness) return undefined;
    const routing = await bridge.get(`/api/members/${encodeURIComponent(id)}/model-routing`).catch(() => null);
    return phoneEngineStatus(engineInUse({ agent, routing: routing?.configuration, health: routing?.health || {}, harnesses }));
  }
  /** The engines this computer offers a member, as the phone's picker lists them (contract 0.13). */
  const phoneEngine = row => ({ id: String(row.id), label: harnessLabel(row.id) === row.id ? String(row.label || row.id) : harnessLabel(row.id), vendor: String(row.vendor || ''),
    status: String(row.status || 'unknown'), statusLabel: readinessLabel(row.status), ready: row.status === 'ready', takesModel: harnessTakesModel(row.id),
    defaultModel: String(row.defaults?.model || ''), detail: clip(row.detail, 200) });
  /** A member's engine, model, effort and fallbacks, and which one answers now (contract 0.13, ADR-0291). */
  async function phoneRuntime(id, extra = {}) {
    const [profile, context, harnesses, routing] = await Promise.all([bridge.get(`/api/control-plane/members/${encodeURIComponent(id)}`), bridge.get('/api/ownership/context'),
      harnessCatalog(), bridge.get(`/api/members/${encodeURIComponent(id)}/model-routing`).catch(() => null)]);
    const harness = normalizeHarnessAssignment(profile.harness);
    const configuration = normalizeModelRouting(routing?.configuration ?? profile.modelRouting);
    const using = engineInUse({ agent: { harness: profile.harness, modelRouting: configuration, permissions: profile.permissions, workspace: profile.workspace, projects: profile.projects }, routing: configuration, health: routing?.health || {}, harnesses });
    return { memberID: id, revision: Number(profile.revision) || 0, harness: harness.id, label: harnessLabel(harness.id), model: harness.model, effort: harness.effort,
      engines: harnesses.map(phoneEngine), fallbacks: configuration.fallbacks.map(route => ({ harness: route.harness.id, label: harnessLabel(route.harness.id), model: route.harness.model || '' })),
      engine: phoneEngineStatus(using), canEdit: Boolean(context?.canWrite), ...extra };
  }
  async function execute(command, parameters, { deviceID, requestID, effects = { begin() {}, refused() {} } }) {
      if (command === 'snapshot') {
        z.object({}).strict().parse(parameters);
        const [{ members }, remotes, context, channels, status, settings] = await Promise.all([tools.list_members(), bridge.get('/api/remote/members'), bridge.get('/api/ownership/context'), bridge.get('/api/channels').catch(() => null), bridge.get('/api/status/snapshot').catch(() => null), bridge.get('/api/system/settings').catch(() => null)]);
        // Each member's reading voice (contract 0.8, ADR-0276): the same voice
        // the desktop reads it with, saved or given by the squad.
        const voices = memberVoices(Object.values(channels?.agentChannelAccess || {}).filter(access => !access.removed && access.agent?.id).map(access => access.agent));
        // The avatar style the phone mirrors (contract 0.7, ADR-0272).
        const avatarStyle = ['flat', '3d', 'clay'].includes(settings?.avatarStyle) ? settings.avatarStyle : '';
        // The member's bird (ADR-0243), as the same /avatars/birds/<bird>.webp
        // the menu bar reads; uploaded pictures stay on the computer.
        // A picture the person uploaded travels as `picture:<hash>` (ADR-0252).
        const avatars = new Map(members.map(row => [row.id, phoneAvatar(avatarOf(channels, status, row.id))]).filter(([, avatar]) => avatar));
        const harnesses = await cachedCatalog();
        const engines = new Map(await Promise.all(members.map(async row => [row.id, await engineStatus(row.id, channels?.agentChannelAccess?.[row.id]?.agent, harnesses)])));
        // Recency for Recent chats: the newest direct turn per member, and
        // each group's newest message (contract 0.4).
        const previews = new Map();
        const lastTurns = new Map(await Promise.all(members.map(async row => {
          const transcript = await tools.get_conversation({ member_id: row.id, limit: 1 }).catch(() => null);
          const last = (transcript?.messages || []).at(-1);
          // The newest message's first words, for the phone's widgets (0.19).
          if (last?.body && (last.role === 'user' || last.completedAt)) previews.set(row.id, { from: last.role === 'user' ? 'you' : 'member', text: clip(withoutAsks(last.body), 140) });
          return [row.id, last ? last.completedAt || last.startedAt || null : null];
        })));
        const groups = groupsOf(channels).map(group => {
          const last = groupMessages(channels, group.id).at(-1);
          return { id: group.id, name: group.name, memberIDs: [...(group.memberIds || [])], createdAt: group.createdAt || '',
            lastMessageAt: last?.createdAt || null, preview: last ? { author: last.role === 'user' ? 'You' : last.authorName || last.agentId || 'Member', text: clip(last.body, 140) } : null };
        }).sort((a, b) => String(b.lastMessageAt || b.createdAt).localeCompare(String(a.lastMessageAt || a.createdAt))).slice(0, 50);
        // The newest scheduled-job result per member (contract 0.16): the
        // phone notices a new one on a refresh and the chat moves up.
        const jobResults = latestJobResults((await bridge.get('/api/routines').catch(() => null))?.routines || []);
        for (const [id, result] of jobResults) if (!lastTurns.get(id) || String(result.at) > String(lastTurns.get(id))) lastTurns.set(id, result.at);
        return { computer: { id: computerID, name: computerName, version, connectedAt: new Date().toISOString() },
          capabilities: [...(assignTask ? ['tasks', ...(context.canWrite ? ['delegate'] : [])] : []), ...(announcements ? ['announcements'] : []), ...(rootDir ? ['avatars'] : []), ...(channels ? ['groups'] : []), ...(cards ? ['cards', 'inbox'] : []), ...(offers ? ['offers'] : []), 'dream-words', 'marketplace', 'feedback', 'voices', 'profiles', 'profileEdits', 'publish', 'runtime', 'onboardingLink', 'push', 'activity', 'activityPush', 'jobs', 'queues', 'mailbox', ...(cards ? ['questions', 'watch'] : []), ...(uploads ? ['attachments'] : [])],
          ...(context.actor ? { account: { id: context.actor.id, name: context.actor.name || '', email: context.actor.email || '' } } : {}),
          members: members.map(row => {
            const remote = (Array.isArray(remotes) ? remotes : remotes?.members || []).find(remote => remote.memberId === row.id);
            return { id: row.id, name: row.name || row.id, role: row.role || '', presence: row.presence || 'unknown',
              harness: typeof row.harness === 'string' ? row.harness : row.harness?.id || '',
              executionMode: remote ? 'remoteComputer' : 'workspace', computerName: remote?.label || computerName,
              workspace: remote?.workspace || row.lastWorkspace || '', ...(engines.get(row.id) ? { engine: engines.get(row.id) } : {}), ...(activity.forPhone(row.id, deviceID) ? { activity: activity.forPhone(row.id, deviceID) } : {}), ...(previews.get(row.id) ? { lastMessage: previews.get(row.id) } : {}), ...(avatars.has(row.id) ? { avatar: avatars.get(row.id) } : {}), ...(voices.get(row.id) ? { voice: voices.get(row.id) } : {}), ...(lastTurns.get(row.id) ? { lastMessageAt: lastTurns.get(row.id) } : {}), ...(jobResults.has(row.id) ? { latestJob: jobResults.get(row.id) } : {}) };
          }), ...(channels ? { groups } : {}), ...(avatarStyle ? { appearance: { avatarStyle } } : {}), ...(uploads ? { attachmentLimits: ATTACHMENT_LIMITS } : {}) };
      }
      // A Live Activity's push token (contract 0.19, ADR-0329): kept by the
      // relay, so this computer can update the activity while Squad is closed.
      if (command === 'activity.register') {
        const pusher = activityPush();
        return pusher ? pusher.register(deviceID, parameters) : { registered: false, delivery: 'unavailable', reason: 'relay_off' };
      }
      if (command === 'conversation') {
        // `jobs: true` (contract 0.16): the phone renders turns without a
        // prompt, so scheduled-job results join the chat. Older phones never
        // send it and see what they always saw.
        const { memberID: id, jobs: withJobs = false } = memberID.extend({ jobs: z.boolean().optional() }).strict().parse(parameters);
        const recipient = await member(id);
        const state = await readHistory?.(id) || {};
        const transcript = await tools.get_conversation({ member_id: id, limit: 60, since: state.conversationStartedAt || '' });
        const { messages, turns, acknowledgedRequests } = phoneHistory({
          member: { ...recipient, conversationStartedAt: state.conversationStartedAt },
          attachmentsForPhone: phoneAttachments, saved: state.saved, incoming: transcript.messages, queue: state.queue, deviceID,
        });
        const byTurn = await cardsFor(id, recipient.name || id, messages);
        // A failure here must not cost the person the conversation.
        const asked = await offers?.cardsFor(id, recipient.name || id, turns).catch(failure => { log(`Connect and folder cards were left out: ${failure.message}`); return null; });
        for (const [turn, list] of asked || []) byTurn.set(turn, [...(byTurn.get(turn) || []), ...list]);
        if (offers) for (const turn of turns) turn.reply = withoutAsks(turn.reply);
        // Prefer links in the newest replies. Older messages may precede them in this page.
        const previewLinks = new Map();
        if (artifacts) for (const row of messages.toReversed()) {
          if (row.role !== 'agent' || !row.body || row.body.includes('```products')) continue;
          const link = row.body.match(/\]\(\/squad-members\/[^/\s]+\/library\?artifact=(artifact_[a-f0-9-]{36})\)/);
          if (link) previewLinks.set(row.requestId, link[1]);
          if (previewLinks.size >= 4) break;
        }
        for (const turn of turns) {
          const attached = byTurn.get(turn.id);
          if (attached?.length) turn.cards = attached;
          const artifact = previewLinks.get(turn.id);
          if (artifact) {
            const preview = await artifacts.previewProducts(artifact, { memberId: id }).catch(() => null);
            if (preview) turn.productPreview = preview;
          }
        }
        const queue = state.queue || await bridge.get(`/api/queues/${encodeURIComponent(id)}`).catch(() => null);
        const receipts = {
          ...(state.queue ? { acknowledgedRequests } : {}),
          ...(queue?.paused ? { queue: { paused: true, reason: clip(queue.pauseReason, 300), waiting: (queue.items || []).filter(item => item.status === 'queued').length } } : {}),
        };
        if (!withJobs) return { turns, ...receipts };
        const routines = (await bridge.get(`/api/routines?memberId=${encodeURIComponent(id)}`).catch(() => null))?.routines || [];
        const results = jobTurns(routines, id, { since: state.conversationStartedAt });
        const savedJobIds = new Set(results.map(turn => `automation-result-${turn.job.runID}`));
        return { turns: [...turns.filter(turn => !savedJobIds.has(turn.id)), ...results]
          .sort((a, b) => String(a.at).localeCompare(String(b.at))).slice(-60), ...receipts };
      }
      // Lets a paused member's accepted messages run (contract 0.16, ADR-0300).
      if (command === 'queue.resume') {
        const { memberID: id } = memberID.strict().parse(parameters);
        const context = await bridge.get('/api/ownership/context');
        if (!context?.canWrite) throw Error('This Squad is read-only here; resume the queue on the computer.');
        await member(id);
        const queue = await bridge.post(`/api/queues/${encodeURIComponent(id)}/resume`, {});
        return { memberID: id, paused: Boolean(queue.paused) };
      }
      if (command === 'message') {
        // `typed` (contract 0.18, capability dream-words): the phone typed this
        // message itself, and `pasted` is what it pasted. Shared or forwarded
        // text comes without it and teaches no dream (ADR-0293).
        const { memberID: id, text: caption, attachments: ids, typed } = withAttachments(memberID.extend({ typed: z.object({ pasted: z.array(z.string().max(20000)).max(20) }).strict().optional() })).parse(parameters);
        const recipient = await member(id);
        await requireLocalExecution(id);
        if (!recipient.lastWorkspace) throw Error('Choose this member’s workspace in Squad on your computer first.');
        const files = await attached(deviceID, ids);
        const text = caption || attachmentOnlyPrompt(files);
        // The turn that answers this is this phone's: its lock screen follows
        // it (0.19). Said before the queue takes it, which can start the turn at once.
        activity.expect(id, deviceID);
        const body = { text, typedBy: 'person', ...(files.length ? { attachments: files } : {}), workspace: recipient.lastWorkspace, clientRequestId: `mobile_${deviceID}_${requestID}` };
        // Paired DMs are admitted in process. If that path fails the message
        // still goes, over HTTP and untyped (teaching nothing), and the bridge
        // says so once. A half-done direct enqueue is safe: the same receipt
        // id makes the store return the item it already holds.
        let item = null;
        if (enqueue) {
          try { item = await enqueue(id, typed && caption ? withPhoneWords(body, text, typed.pasted) : body); }
          catch {
            if (!directFailed) { directFailed = true; log("Phone delivery fell back to the HTTP queue. No typed words were attached."); }
          }
        }
        item ||= await bridge.post(`/api/queues/${encodeURIComponent(id)}/items`, body).catch(failure => { activity.unexpect(id, deviceID); throw failure; });
        return { messageID: item.id, status: item.status };
      }
      if (command === 'delegate' && assignTask) {
        const input = memberID.extend({ title: z.string().trim().min(1).max(160), detail: z.string().max(2000).default('') }).strict().parse(parameters);
        const recipient = await member(input.memberID);
        await requireLocalExecution(recipient.id);
        const context = await bridge.get('/api/ownership/context');
        if (!context.canWrite || context.state !== 'ready') throw Error('This Squad is read-only. Choose an authorized Squad on your computer before assigning work.');
        activity.expect(recipient.id, deviceID);
        const receipt = await assignTask({ from: { id: `person:${context.actor.id}`, name: context.actor.name || 'the person' }, to: recipient,
          title: input.title, detail: input.detail, requestId: `mobile_${deviceID}_${requestID}` }).catch(failure => { activity.unexpect(recipient.id, deviceID); throw failure; });
        return { taskID: receipt.taskId, status: receipt.status === 'done' ? 'completed' : receipt.status, assignee: recipient.id };
      }
      if (command === 'tasks' && assignTask) {
        z.object({}).strict().parse(parameters);
        const { tasks } = await bridge.get('/api/work');
        return { tasks: [...tasks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 50).map(task => ({
          id: task.id, title: task.title, detail: task.detail, assignee: task.memberId, updatedAt: task.updatedAt,
          status: task.status === 'done' ? 'completed' : task.status === 'blocked' ? 'failed' : task.status === 'doing' ? 'running' : 'queued',
        })) };
      }
      if (command === 'announcements' && announcements) {
        const { appVersion } = z.object({ appVersion: z.string().regex(/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/).max(60).default('0.1.0') }).strict().parse(parameters);
        return announcements.list({ platform: 'ios', version: appVersion });
      }
      if (command === 'announcement.act' && announcements) {
        const { id, action, step } = z.object({ id: z.string().regex(/^[\w-]{1,100}$/), action: z.enum(['seen', 'dismiss']), step: z.number().int().min(0).max(49).default(0) }).strict().parse(parameters);
        return announcements.act(id, action, step);
      }
      if (command === 'avatar' && rootDir) {
        const input = z.union([z.object({ bird: z.string().regex(/^[a-z]{1,40}$/) }).strict(), memberID.strict()]).parse(parameters);
        if ('bird' in input) {
          const data = birdFromAvatar(`/avatars/birds/${input.bird}.webp`) ? await birdFile(input.bird) : null;
          if (!data || data.length > AVATAR_BYTES) throw Error('This bird is not on this computer.');
          return { contentType: 'image/webp', data: data.toString('base64'), key: input.bird };
        }
        await member(input.memberID);
        const [channels, status] = await Promise.all([bridge.get('/api/channels').catch(() => null), bridge.get('/api/status/snapshot').catch(() => null)]);
        const avatar = avatarOf(channels, status, input.memberID), bird = birdFromAvatar(avatar);
        if (bird) return execute('avatar', { bird }, {});
        const match = PICTURE.exec(String(avatar || ''));
        if (!match || Buffer.byteLength(match[2], 'base64') > AVATAR_BYTES) throw Error('This member has no picture to send.');
        return { contentType: match[1], data: match[2], key: pictureKey(avatar) };
      }
      if (command === 'group.conversation') {
        const { groupID: id } = groupID.strict().parse(parameters);
        const state = await bridge.get('/api/channels');
        if (!groupsOf(state).some(group => group.id === id)) throw Error('This group chat is no longer on the computer.');
        return { messages: groupMessages(state, id).slice(-60).map(message => ({ id: message.id, role: message.role === 'user' ? 'person' : 'member',
          ...(message.role === 'user' ? {} : { memberID: message.agentId || '' }), authorName: message.role === 'user' ? 'You' : message.authorName || message.agentId || 'Member',
          body: String(message.body || '').slice(0, 20000), status: messageStatus(message.status), createdAt: message.createdAt || '',
          ...(phoneAttachments(message.attachments).length ? { attachments: phoneAttachments(message.attachments) } : {}) })) };
      }
      if (command === 'group.message') {
        const { groupID: id, text: typed, attachments: ids } = withAttachments(groupID).parse(parameters);
        const state = await bridge.get('/api/channels');
        const group = groupsOf(state).find(item => item.id === id);
        if (!group) throw Error('This group chat is no longer on the computer.');
        const files = await attached(deviceID, ids);
        const text = typed || attachmentOnlyPrompt(files);
        const { members } = await tools.list_members();
        const roster = members.filter(row => group.memberIds.includes(row.id));
        // Who answers, by the desktop's rules (ADR-0108): mentions and @here
        // win, otherwise the group's responder mode; Auto asks the bridge.
        const mentions = resolveMentions(text, roster.map(row => ({ id: row.id, name: row.name || row.id, formerNames: state.agentChannelAccess?.[row.id]?.agent?.formerNames || [] })), { byName: true });
        let pick = null;
        if (needsResponderPick(mentions, group)) {
          const lines = groupMessages(state, id).slice(-6).map(message => `${message.role === 'user' ? 'You' : message.authorName || message.agentId}: ${String(message.body).slice(0, 240)}`);
          pick = await bridge.post(`/api/channels/${encodeURIComponent(id)}/responders/pick`, { message: text, members: roster.map(row => ({ id: row.id, name: row.name || row.id, role: row.role || '', purpose: '' })), lines })
            .then(data => data?.responder ? { ...data.responder, memberIds: data.memberIds } : { reason: data?.reason || 'pick unavailable' }).catch(failure => ({ reason: `pick failed: ${failure.message}` }));
        }
        const recipients = resolveResponderRecipients({ mentions, channel: group, pick }).memberIds.filter(memberId => roster.some(row => row.id === memberId));
        const remotes = await bridge.get('/api/remote/members').catch(() => []);
        const remoteIds = new Set((Array.isArray(remotes) ? remotes : remotes?.members || []).map(row => row.memberId));
        const messageID = `mobile-${randomUUID()}`, threadId = `thread-${randomUUID()}`, at = new Date().toISOString();
        // From here the post exists; a throw after this must not repost it on Retry (ADR-0294 amendment).
        effects.begin();
        await bridge.put('/api/channels/sync', {
          threads: [{ id: threadId, channelId: id, parentMessageId: messageID, title: text.slice(0, 160), creatorId: 'person', memberIds: recipients, createdAt: at, updatedAt: at }],
          messages: { [id]: [{ id: messageID, role: 'user', body: text, authorName: 'You', threadId, targetMemberIds: recipients, status: 'complete', createdAt: at, updatedAt: at, ...(files.length ? { attachments: files } : {}) }] },
        });
        const deliveries = await Promise.all(recipients.map(async memberId => {
          if (remoteIds.has(memberId)) return { memberID: memberId, status: 'skipped', reason: 'Runs on another computer.' };
          const row = roster.find(item => item.id === memberId);
          const workspace = (await bridge.get(`/api/control-plane/members/${encodeURIComponent(memberId)}`).catch(() => null))?.workspace || row?.lastWorkspace || '';
          if (!workspace) return { memberID: memberId, status: 'skipped', reason: 'Choose this member’s workspace in Squad on your computer first.' };
          try {
            const run = await bridge.post('/api/runs', { agentId: memberId, prompt: text, workspace, title: text.slice(0, 120), ...(files.length ? { attachments: files.map(file => file.id) } : {}), channel: { channelId: id, channelName: group.name, threadId, parentMessageId: messageID, operatorReply: true } });
            return { memberID: memberId, status: run.status === 'running' ? 'running' : 'queued' };
          } catch (failure) { return { memberID: memberId, status: 'failed', reason: String(failure.message || failure) }; }
        }));
        return { messageID, deliveries };
      }
      if (command === 'card.act' && cards) {
        const { cardID, action } = z.object({ cardID: z.string().min(3).max(300), action: z.string().regex(/^[a-z_]{1,40}$/) }).strict().parse(parameters);
        effects.begin();
        try { return { card: await decide(cardID, action) }; }
        // Allowing twice is allowing once and the message has one receipt, so Retry may run it again.
        catch (failure) { if (offers?.handles(cardID)) effects.refused?.(); throw failure; }
      }
      // The person's answer to a member's question (contract 0.20): the same
      // route the desktop's question card posts to. Receipt-protected, so a
      // retry is answered from the receipt and the member hears it once.
      if (command === 'question.answer' && cards) {
        const { questionID, answer } = z.object({ questionID: z.string().regex(/^ask-[A-Za-z0-9-]{1,80}$/), answer: z.string().trim().min(1).max(4000) }).strict().parse(parameters);
        effects.begin();
        try { await bridge.post('/api/chat/question', { requestId: questionID, answer }); }
        catch (failure) { return { answered: false, reason: String(failure.message || 'This question is no longer waiting.').slice(0, 300) }; }
        return { answered: true };
      }
      if (command === 'inbox' && cards) {
        z.object({}).strict().parse(parameters);
        return inbox();
      }
      // A member's reading voice, changed from the phone (contract 0.9, ADR-0276):
      // the same revision-checked edit the desktop's Voice page makes.
      if (command === 'member.voice') {
        const { memberID: id, voice } = memberID.extend({ voice: z.string().min(2).max(20) }).strict().parse(parameters);
        if (!voiceById(voice)) throw Error('Choose one of Squad\'s ten voices.');
        const context = await bridge.get('/api/ownership/context');
        if (!context?.canWrite) throw Error('This Squad is read-only here; change the voice on the computer.');
        await member(id);
        const profile = await bridge.get(`/api/control-plane/members/${encodeURIComponent(id)}`);
        const saved = await bridge.patch(`/api/control-plane/members/${encodeURIComponent(id)}`, { voice: voiceById(voice).id, expectedRevision: profile.revision });
        return { memberID: id, voice: voiceById(saved.voice)?.id || voiceById(voice).id };
      }
      // A member's profile, read and edited from the phone (contract 0.10,
      // ADR-0279): the same revision-checked profile the desktop's Edit
      // Profile saves, in the signed-in owner's Squad on this computer. A
      // stale revision is refused, so the phone and the desktop never
      // overwrite each other's edit unseen.
      if (command === 'member.profile') {
        const { memberID: id } = memberID.strict().parse(parameters);
        await member(id);
        const [profile, context, avatar] = await Promise.all([bridge.get(`/api/control-plane/members/${encodeURIComponent(id)}`), bridge.get('/api/ownership/context'), currentAvatar(id)]);
        return phoneProfile(id, profile, context, avatar);
      }
      if (command === 'member.skills') {
        const { memberID: id, query, offset } = memberID.extend({ query: z.string().max(200).default(''), offset: z.number().int().min(0).max(100000).default(0) }).strict().parse(parameters);
        await member(id);
        const profile = await bridge.get(`/api/control-plane/members/${encodeURIComponent(id)}`);
        const catalog = await bridge.get(`/api/skills/catalog?${new URLSearchParams({ q: query, workspace: profile.workspace || '', offset: String(offset) })}`);
        return { skills: (catalog.skills || []).filter(skill => !skill.unavailable).map(skill => ({ id: String(skill.id), name: clip(skill.name || skill.id, 80),
          category: clip(skill.category, 60), description: clip(skill.description || skill.manifest?.description, 280), local: skill.local === true })),
          total: Number(catalog.total) || 0, hasMore: catalog.hasMore === true };
      }
      if (command === 'member.avatar.set') {
        const { memberID: id, bird, expectedRevision } = memberID.extend({ bird: z.string().regex(/^[a-z]{1,40}$/), expectedRevision: z.number().int().min(0) }).strict().parse(parameters);
        const context = await bridge.get('/api/ownership/context');
        if (!context?.canWrite) throw Error('This Squad is read-only here; change the avatar on the computer.');
        await member(id);
        const saved = await bridge.put(`/api/control-plane/members/${encodeURIComponent(id)}/avatar`, { bird, expectedRevision });
        return phoneProfile(id, saved, context, saved.avatar);
      }
      if (command === 'member.update') {
        const text = limit => z.string().max(limit * 2);
        const input = memberID.extend({ expectedRevision: z.number().int().min(0), name: text(PROFILE_LIMITS.name).optional(), role: text(PROFILE_LIMITS.role).optional(),
          description: text(PROFILE_LIMITS.description).optional(), instructions: text(PROFILE_LIMITS.instructions).optional(),
          personality: text(PROFILE_LIMITS.personality).optional(), skills: z.array(z.string().trim().min(1).max(500)).max(32).optional() }).strict().parse(parameters);
        const { memberID: id, expectedRevision, ...fields } = input;
        if (!Object.keys(fields).length) throw Error('Change a field before saving.');
        if (fields.name !== undefined && !fields.name.trim()) throw Error('A member needs a name.');
        const context = await bridge.get('/api/ownership/context');
        if (!context?.canWrite) throw Error('This Squad is read-only here; edit the profile on the computer.');
        await member(id);
        const saved = await bridge.patch(`/api/control-plane/members/${encodeURIComponent(id)}`, { ...fields, expectedRevision });
        return phoneProfile(id, saved, context, await currentAvatar(id));
      }
      // A member's engine, model and reasoning effort from the phone (contract
      // 0.13, ADR-0291). The computer checks each against what it has, saves
      // it on the revisioned profile and, when the member had no fallbacks,
      // gives it the desktop's automatic ones so it keeps answering.
      if (command === 'member.runtime') {
        const { memberID: id } = memberID.strict().parse(parameters);
        await member(id);
        return phoneRuntime(id);
      }
      if (command === 'member.runtime.models') {
        const { memberID: id, harness } = memberID.extend({ harness: z.string().regex(/^[a-z0-9][a-z0-9:._-]{0,80}$/) }).strict().parse(parameters);
        await member(id);
        const [profile, harnesses] = await Promise.all([bridge.get(`/api/control-plane/members/${encodeURIComponent(id)}`), harnessCatalog()]);
        const readiness = harnesses.find(row => row.id === harness);
        if (!readiness) throw Error('Choose an engine this computer knows.');
        if (!harnessTakesModel(harness)) return { harness, models: [], defaultModel: '', efforts: [], modelSelection: false, detail: `${harnessLabel(harness)} chooses its own model.` };
        const catalog = await bridge.get(`/api/harnesses/models?${new URLSearchParams({ id: harness, ...(profile.workspace ? { workspace: profile.workspace } : {}) })}`).catch(error => ({ models: [], detail: error.message }));
        const models = (Array.isArray(catalog?.models) ? catalog.models : []).slice(0, 80).map(row => ({ id: String(row.id), label: clip(row.label || row.id, 80), detail: clip(row.detail, 160),
          efforts: (Array.isArray(row.efforts) && row.efforts.length ? row.efforts : effortLevelsFor(harness, readiness, row.id)).map(String).slice(0, 12) }));
        return { harness, models, defaultModel: String(catalog?.defaultModel || readiness.defaults?.model || ''), efforts: effortLevelsFor(harness, readiness, '').slice(0, 12),
          modelSelection: catalog?.modelSelection !== false, detail: clip(catalog?.detail, 200) };
      }
      if (command === 'member.runtime.set') {
        const input = memberID.extend({ expectedRevision: z.number().int().min(0), harness: z.string().regex(/^[a-z0-9][a-z0-9:._-]{0,80}$/),
          model: z.string().max(200).default(''), effort: z.string().max(20).default('') }).strict().parse(parameters);
        const context = await bridge.get('/api/ownership/context');
        if (!context?.canWrite) throw Error('This Squad is read-only here; change the engine on the computer.');
        await member(input.memberID);
        await requireLocalExecution(input.memberID);
        const saved = await bridge.put(`/api/control-plane/members/${encodeURIComponent(input.memberID)}/runtime`, { harness: input.harness, model: input.model, effort: input.effort, expectedRevision: input.expectedRevision });
        return phoneRuntime(input.memberID, { fallbacksSeeded: saved?.fallbacksSeeded === true });
      }
      if (command === 'feedback.send') {
        const input = z.object({ kind: z.enum(['bug', 'feedback']), summary: z.string().min(8).max(200), detail: z.string().max(8000).optional(),
          automatic: z.boolean().optional(), appVersion: z.string().max(40).optional(), device: z.string().max(80).optional() }).strict().parse(parameters);
        const about = [input.appVersion && `Squad for iPhone ${input.appVersion}`, input.device].filter(Boolean).join(' · ');
        return bridge.post('/api/feedback/agent', { kind: input.kind, summary: input.summary,
          detail: [input.detail || '', about ? `(${about})` : ''].filter(Boolean).join('\n\n'),
          reporter: input.automatic ? 'Squad for iPhone, automatically' : 'the person in Squad for iPhone', via: input.automatic ? 'phone-automatic' : 'phone' });
      }
      // The phone's onboarding install id, linked to the account signed in
      // here (contract 0.14, ADR-0292). The phone retries until this answers.
      if (command === 'onboarding.link') {
        const { installId } = z.object({ installId: z.string().regex(/^[A-Za-z0-9-]{8,64}$/) }).strict().parse(parameters);
        const { linked } = await bridge.post('/api/onboarding/link', { installId });
        return { linked: linked === true };
      }
      // Photos and files, in 64 KiB sealed chunks (contract 0.17, ADR-0325). Not
      // receipt-protected: each step is idempotent by the phone's upload id.
      if (command === 'attachment.begin' && uploads) return uploads.begin(deviceID, parameters);
      if (command === 'attachment.chunk' && uploads) return uploads.chunk(deviceID, parameters);
      if (command === 'attachment.finish' && uploads) return uploads.finish(deviceID, parameters);
      // Scheduled jobs (contract 0.16, ADR-0326): the member's routines.
      if (command === 'jobs') {
        const { memberID: id } = memberID.strict().parse(parameters);
        await member(id);
        const [data, context] = await Promise.all([bridge.get(`/api/routines?memberId=${encodeURIComponent(id)}`), bridge.get('/api/ownership/context')]);
        return { jobs: (data?.routines || []).map(phoneJob), canEdit: Boolean(context?.canWrite) && context.state === 'ready', timeZone: macTimeZone(), now: data?.now || new Date().toISOString() };
      }
      if (command === 'job.preview') {
        const { schedule } = z.object({ schedule: z.unknown() }).strict().parse(parameters);
        const preview = await bridge.post('/api/routines/preview', { schedule: scheduleFromPhone(schedule, { fallbackTimeZone: macTimeZone() }) });
        return { summary: preview.description, timeZone: preview.timeZone, next: preview.next || [] };
      }
      if (command === 'job.save') {
        const input = memberID.extend({ jobID: z.string().max(120).optional(), title: z.string().trim().min(1).max(120).optional(), instructions: z.string().trim().min(1).max(12000).optional(),
          schedule: z.unknown().optional(), enabled: z.boolean().optional() }).strict().parse(parameters);
        const recipient = await member(input.memberID);
        await requireWritable();
        const existing = input.jobID ? await bridge.get(`/api/routines/${encodeURIComponent(input.jobID)}`).catch(() => null) : null;
        if (input.jobID && (!existing || existing.memberId !== recipient.id)) throw Error('This scheduled job is no longer on this computer.');
        const schedule = input.schedule === undefined ? undefined : scheduleFromPhone(input.schedule, { fallbackTimeZone: existing?.schedule?.timeZone || macTimeZone() });
        if (existing) {
          const patch = { ...(input.title ? { title: input.title } : {}), ...(input.instructions ? { instructions: input.instructions } : {}), ...(schedule ? { schedule, trigger: 'schedule' } : {}), ...(input.enabled === undefined ? {} : { enabled: input.enabled }) };
          effects.begin();
          return { job: phoneJob(await bridge.put(`/api/routines/${encodeURIComponent(existing.id)}`, patch)) };
        }
        if (!input.title || !input.instructions || !schedule) throw Error('A new job needs a name, what to do, and when.');
        await requireLocalExecution(recipient.id);
        if (!recipient.lastWorkspace) throw Error('Choose this member’s workspace in Squad on your computer first.');
        effects.begin();
        const created = await bridge.post('/api/routines', { memberId: recipient.id, title: input.title, instructions: input.instructions, workspace: recipient.lastWorkspace, schedule, trigger: 'schedule', enabled: input.enabled !== false, timeZone: schedule.timeZone });
        return { job: phoneJob(created) };
      }
      if (command === 'job.delete' || command === 'job.run') {
        const input = memberID.extend({ jobID: z.string().min(1).max(120) }).strict().parse(parameters);
        await member(input.memberID);
        await requireWritable();
        const existing = await bridge.get(`/api/routines/${encodeURIComponent(input.jobID)}`).catch(() => null);
        if (!existing || existing.memberId !== input.memberID) throw Error('This scheduled job is no longer on this computer.');
        effects.begin();
        if (command === 'job.delete') { await bridge.delete(`/api/routines/${encodeURIComponent(existing.id)}`); return { deleted: true, jobID: existing.id }; }
        const started = await bridge.post(`/api/routines/${encodeURIComponent(existing.id)}/run`, {});
        return { job: phoneJob(started.routine) };
      }
      if (marketplace.commands.includes(command)) return marketplace.execute(command, parameters, { deviceID, requestID, effects });
      throw Error('This action is unavailable from a phone.');
  }
  return {
    /** Marketplace adds a phone decided, for the Squad window (ADR-0256). */
    marketplacePending: () => marketplace.pending(),
    /** Sign-ins a phone sent here, for the Squad window (ADR-0367). */
    offers: () => offers?.pending() || [],
    claimOffer: async id => offers ? offers.claim(id) : false,
    closeOffer: async id => offers ? offers.closed(id) : '',
    claimMarketplace: requestID => marketplace.claim(requestID),
    settleMarketplace: value => marketplace.settle(value),
    assertCurrent: () => bridge.get('/api/ownership/context'),
    execute,
    /** Team decisions the Squad window has not carried out yet (ADR-0252). */
    /** A member's display name, for notifications (ADR-0324). */
    memberName: async id => (await member(id)).name || '',
    teamDecisions: () => (cards ? cards.entries().filter(entry => entry.kind === 'team' && entry.desktopApplied === false) : []).map(({ id, receiptId, runId, memberId, workspace, proposal, action, state }) => ({ cardID: id, receiptId, runId, memberId, workspace, proposal, action, state })),
    /** One window carries a decision out; a second one is refused for two minutes. */
    async claimTeam(receiptId) {
      const entry = cards?.teamEntry(receiptId);
      if (!entry || entry.desktopApplied !== false) return false;
      if (entry.claimedAt && Date.now() - Date.parse(entry.claimedAt) < 120_000) return false;
      const id = cards.entries().find(item => item.kind === 'team' && item.receiptId === receiptId).id;
      await cards.set(id, { claimedAt: new Date().toISOString() });
      return true;
    },
    /** The window carried a decision out, or the person decided on the Mac. */
    async settleTeam({ receiptId, state, result = '', runId = '' }) {
      if (!cards) throw Error('Cards are unavailable.');
      const entry = cards.teamEntry(receiptId);
      const id = entry ? cards.entries().find(item => item.kind === 'team' && item.receiptId === receiptId).id : `team:${runId || 'desktop'}:${receiptId}`;
      const final = entry?.state && entry.state !== 'requested' ? entry.state : state;
      return cards.set(id, { kind: 'team', receiptId, ...(runId && !entry?.runId ? { runId } : {}), state: final, ...(final === state && result ? { result: String(result).slice(0, 300) } : {}), desktopApplied: true, settledAt: new Date().toISOString() });
    },
  };
}