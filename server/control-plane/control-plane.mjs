// Pure control-plane logic (ADR-0109): tool definitions, argument validation,
// loopback checks, secret redaction, outcome mapping and the two stdio
// framings. No I/O here so scripts/check-control-plane.mjs can import it
// without a bridge. The stdio entry point is mcp-server.mjs.

import { MANAGEMENT_TOOLS } from './management.mjs';
import { isLiveRunStatus } from '../../src/lib/run-status.js';
import { APP_TOOLS } from './app-tools.mjs';
import { OWNERSHIP_TOOLS } from './ownership-tools.mjs';
import { toolAnnotations } from './tool-safety.mjs';

export const SERVER_NAME = 'autohand-squad-control-plane';
export const SERVER_VERSION = '2.5.0';
export const PROTOCOL_VERSIONS = ['2024-11-05', '2025-03-26', '2025-06-18'];
export const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:19821';
export const MAX_MESSAGES = 200;
export const MAX_TAIL_LINES = 60;
export const MAX_WAIT_MS = 600_000;
export const DEFAULT_WAIT_MS = 45_000; // under the 60 s after which many clients give up on a call
export const PROGRESS_INTERVAL_MS = 5_000;
export const POLL_INTERVAL_MS = 400;

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** Parse and accept only a loopback bridge origin; throws with the reason otherwise. */
export function parseBridgeUrl(input) {
  const raw = String(input || '').trim();
  if (!raw) throw new Error('bridge URL is required');
  let url;
  try { url = new URL(raw); } catch { throw new Error(`bridge URL is not a valid URL: ${raw}`); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error(`bridge URL must be http or https: ${raw}`);
  const host = url.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(`bridge URL must point at this machine (127.0.0.1, localhost or ::1); refusing ${host}. The control plane never exposes a remote bridge.`);
  }
  if (url.username || url.password) throw new Error('bridge URL must not carry credentials');
  return url.origin;
}

// Anything that looks like a credential is replaced before it leaves the
// bridge: vendor API keys, GitHub and Slack tokens, AWS access keys, JWTs,
// bearer headers, key=value secrets and long bare hex or base64 runs. Paths
// are kept (the long-run patterns exclude '/').
const SECRET_PATTERNS = [
  /\b(?:sk|rk|pk)-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/gi,
  /\b[A-Fa-f0-9]{40,}\b/g,
  /\b[A-Za-z0-9_-]{48,}={0,2}(?![A-Za-z0-9_\/-])/g,
];
const KEY_VALUE_SECRET = /\b(api[_-]?key|secret|token|password|passwd|authorization|credential)(s?["']?\s*[:=]\s*["']?)([^\s"',;]{6,})/gi;

export function redactSecrets(text) {
  let value = String(text ?? '');
  for (const pattern of SECRET_PATTERNS) value = value.replace(pattern, '[redacted]');
  value = value.replace(KEY_VALUE_SECRET, (_match, key, separator) => `${key}${separator}[redacted]`);
  return value;
}

/** Last `lines` log lines of a run summary, redacted. */
export function redactedTail(logs, lines = 20) {
  const take = Math.max(1, Math.min(Number(lines) || 20, MAX_TAIL_LINES));
  return (Array.isArray(logs) ? logs : [])
    .map((entry) => (typeof entry === 'string' ? entry : `${entry?.source ? `[${entry.source}] ` : ''}${entry?.line || ''}`))
    .filter(Boolean)
    .slice(-take)
    .map((line) => redactSecrets(line).slice(0, 500));
}

/** Map a bridge run summary to a wait outcome, or null while it is still live. */
export function runOutcome(run) {
  const status = String(run?.status || '');
  if (isLiveRunStatus(status)) return null;
  const actions = Array.isArray(run?.channelActions) ? run.channelActions : [];
  if (actions.some((action) => action?.status === 'proposed')) {
    return { outcome: 'needs-you', reason: 'The member proposed a channel action that is waiting for your approval in the app.' };
  }
  if (status === 'completed') return { outcome: 'settled', reason: '' };
  if (status === 'stopped') return { outcome: 'failed', reason: 'The run was stopped.' };
  if (status === 'failed') return { outcome: 'failed', reason: lastErrorLine(run?.logs) || 'The run failed.' };
  return { outcome: 'failed', reason: `Unknown run status ${status || '(empty)'}.` };
}

/** Map a bridge goal record to a wait outcome, or null while it is running. */
export function goalOutcome(goal) {
  const status = String(goal?.status || '');
  if (status === 'running') return null;
  if (status === 'completed') return { outcome: 'settled', reason: '' };
  if (status === 'paused') return { outcome: 'needs-you', reason: goal?.pauseReason || 'The goal is paused and waits for you to resume it.' };
  if (status === 'blocked') return { outcome: 'needs-you', reason: 'The member reported the goal as blocked.' };
  if (status === 'failed') return { outcome: 'failed', reason: goal?.error || 'The goal failed.' };
  if (status === 'cancelled') return { outcome: 'failed', reason: 'The goal was cancelled.' };
  return { outcome: 'failed', reason: `Unknown goal status ${status || '(empty)'}.` };
}

function lastErrorLine(logs) {
  const entries = Array.isArray(logs) ? logs : [];
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry?.source === 'stderr' && entry.line) return redactSecrets(entry.line).slice(0, 300);
  }
  return '';
}

// ---- tool schemas ---------------------------------------------------------

const id = (description) => ({ type: 'string', minLength: 1, maxLength: 200, description });

const ATTACHMENT_IDS = { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 40 }, description: 'Files from attach_file.' };

export const TOOLS = [
  {
    name: 'list_members',
    description: 'The members of the selected Squad: id, name, role, whether they are working now, their engine and last folder. Start here; every other tool takes the member id. query narrows by name or role.',
    inputSchema: { type: 'object', properties: { query: { type: 'string', maxLength: 100 } }, additionalProperties: false },
  },
  {
    name: 'list_channels',
    description: 'Channels with their members, projects and thread and message counts from the bridge\'s channel state.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_messages',
    description: 'Read a channel\'s threads and messages, or a member\'s bridge-owned run and goal summaries with redacted replies and log tails. Use get_conversation for the actual direct-message transcript.',
    inputSchema: {
      type: 'object',
      properties: {
        channel_id: id('Channel to read.'),
        thread_id: id('Only this thread of the channel.'),
        member_id: id('Member whose bridge-owned runs and goals to read.'),
        limit: { type: 'integer', minimum: 1, maximum: MAX_MESSAGES, description: `Newest items to return (default 50, max ${MAX_MESSAGES}).` },
        before: { type: 'string', maxLength: 40, description: 'ISO timestamp; only items created before it.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'search',
    description: 'Search the bridge index: channel messages, channels, runs, and whatever the app has pushed (members, tasks, handoffs, canvases, workflow runs). Snippets wrap hits in <mark>.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 500 },
        types: { type: 'string', maxLength: 200, description: 'Comma list of message,channel,member,run,task,handoff,canvas,workflow.' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_channel',
    description: 'Create a channel on the bridge. It appears in the app on its next channel reload.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 80 },
        visibility: { type: 'string', enum: ['public', 'private'] },
        member_ids: { type: 'array', items: id('Member id.'), maxItems: 50 },
        section: { type: 'string', maxLength: 80 },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'send_message',
    description: 'Start separate work outside the member\'s chat: an independent run (mode "run", default) or a long-running goal (mode "goal"), which appears under Work and not in their conversation. To talk to a member use message_member; to give them a task use assign_task; to post in a channel use send_channel_message. Also accepts channel_id (with member_id to have one member answer in the thread) for existing integrations. Runs need a workspace folder; when omitted, the member\'s last one is reused.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 1, maxLength: 20000 },
        channel_id: id('Channel to post in.'),
        thread_id: id('Reply inside this existing thread instead of opening one.'),
        member_id: id('Member to dispatch.'),
        workspace: { type: 'string', maxLength: 1000, description: 'Absolute project folder the member works in.' },
        mode: { type: 'string', enum: ['run', 'goal'] },
        author: { type: 'string', maxLength: 80, description: 'Display name recorded on the channel message (default "Control plane").' },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'wait_for_reply',
    description: `Wait for an answer. Pass what the sending tool returned: run_id (send_message, send_channel_message), goal_id, or member_id with message_id (message_member, assign_task). Returns outcome settled, needs-you, failed or timed-out, with the reply; keys and tokens are replaced with [redacted]. timed-out means the work is still going: call again with the same ids. Waiting never cancels or resends anything. Reports progress every few seconds to clients that ask for it.`,
    inputSchema: {
      type: 'object',
      properties: {
        run_id: id('Run to wait for.'),
        goal_id: id('Goal to wait for.'),
        member_id: id('With message_id: the member it was sent to.'),
        message_id: id('Message receipt to wait for.'),
        timeout_ms: { type: 'integer', minimum: 1000, maximum: MAX_WAIT_MS, description: `Default ${DEFAULT_WAIT_MS}. Many clients stop a call after 60 seconds; ask for longer only if yours allows it.` },
        tail_lines: { type: 'integer', minimum: 1, maximum: MAX_TAIL_LINES, description: 'Log lines in the tail (default 20).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'interrupt',
    description: 'Stop a run (run_id), pause a goal (goal_id), or stop everything the bridge holds for a member (member_id): its warm sessions and live runs, and pause its goals.',
    inputSchema: {
      type: 'object',
      properties: { run_id: id('Run to stop.'), goal_id: id('Goal to pause.'), member_id: id('Member to stop.') },
      additionalProperties: false,
    },
  },
  {
    name: 'set_model',
    description: 'Change the engine, model or reasoning effort a member runs with. Send only what changes: a model alone keeps the engine; a new engine starts on its own default model unless you name one. Get exact ids from list_models. Saved with a revision check and used from the member\'s next turn; work already running is not interrupted. Members on another computer are changed on that computer.',
    inputSchema: {
      type: 'object',
      properties: {
        member_id: id('Member id from list_members.'),
        engine: { type: 'string', minLength: 1, maxLength: 120, description: 'Engine id from list_models, such as codex or claude. Omit to keep the current one.' },
        model: { type: 'string', maxLength: 200, description: 'Exact model id from list_models; an empty string returns to the engine\'s default.' },
        effort: { type: 'string', maxLength: 20, description: 'Reasoning effort the engine and model take; an empty string returns to the default.' },
        expected_revision: { type: 'integer', minimum: 0, description: 'Refuse the change if the member\'s profile was edited since this revision.' },
      },
      required: ['member_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_models',
    description: 'Without engine: the engines on this computer and whether each is ready. With engine: the model ids that engine reports, for set_model. Runs no model and changes nothing.',
    inputSchema: { type: 'object', properties: { engine: { type: 'string', minLength: 1, maxLength: 120 }, query: { type: 'string', maxLength: 100, description: 'Only models whose id or name contains this.' } }, additionalProperties: false },
  },
  {
    name: 'assign_task',
    description: 'Give a member a task. It appears in their Tasks and is queued behind their current work; they report its outcome on the task. Use this for work to be done, message_member for conversation. Reuse request_id when retrying: the same task is never added twice. Wait with wait_for_reply (member_id and the returned message_id), or check later with get_task.',
    inputSchema: { type: 'object', properties: { member_id: id('Member who does the work.'), title: { type: 'string', minLength: 1, maxLength: 160 }, detail: { type: 'string', maxLength: 2000, description: 'What done looks like, self-contained.' }, request_id: { type: 'string', minLength: 1, maxLength: 128 }, attachment_ids: ATTACHMENT_IDS }, required: ['member_id', 'title', 'request_id'], additionalProperties: false },
  },
  {
    name: 'list_tasks',
    description: 'Members\' tasks, most recently changed first, with status and outcome. Unfinished ones unless you ask for a status.',
    inputSchema: { type: 'object', properties: { member_id: id('Only this member.'), status: { type: 'string', enum: ['unfinished', 'open', 'doing', 'blocked', 'done', 'all'] }, limit: { type: 'integer', minimum: 1, maximum: 100 }, offset: { type: 'integer', minimum: 0, maximum: 100000 } }, additionalProperties: false },
  },
  {
    name: 'get_task',
    description: 'Read one task in full: detail, status, outcome and history.',
    inputSchema: { type: 'object', properties: { task_id: id('Task id from assign_task or list_tasks.') }, required: ['task_id'], additionalProperties: false },
  },
  {
    name: 'list_pending_approvals',
    description: 'What is waiting for the person right now: members\' permission requests and questions, changes members asked to make, proposed routines and channels, suggested teammates, folder requests, handoffs, workflow steps, memory proposals, and secrets or payments they need. Read-only on purpose: only the person can answer, in Squad, so tell them what is waiting.',
    inputSchema: { type: 'object', properties: { member_id: id('Only this member.') }, additionalProperties: false },
  },
  {
    name: 'message_member',
    description: 'Talk to a member: a direct message in their conversation, the same one the person sees in Squad. This is the usual way to ask a member something. Returns a durable message_id at once; messages run in order without interrupting current work, in the member\'s saved workspace unless you pass one. Does not resume a paused queue. Read the answer with wait_for_reply (member_id and message_id).',
    inputSchema: { type: 'object', properties: { member_id: id('Recipient member id from list_members.'), text: { type: 'string', minLength: 1, maxLength: 20000 }, workspace: { type: 'string', minLength: 1, maxLength: 1000, description: 'Explicit project override; otherwise reuse the member workspace.' }, attachment_ids: ATTACHMENT_IDS }, required: ['member_id', 'text'], additionalProperties: false },
  },
  {
    name: 'get_conversation',
    description: 'Read recent direct-message turns, including messages sent from the app or CLI, from the bridge history. Up to 60 turns; use since to filter a conversation boundary. Does not read archived chat files.',
    inputSchema: { type: 'object', properties: { member_id: id('Member id.'), limit: { type: 'integer', minimum: 1, maximum: 60 }, since: { type: 'string', maxLength: 40, description: 'Only turns after this ISO timestamp.' } }, required: ['member_id'], additionalProperties: false },
  },
  {
    name: 'get_member_queue',
    description: 'Read a member\'s queued messages and delivery receipts, replies, failures and pause reason. Does not change queue state.',
    inputSchema: { type: 'object', properties: { member_id: id('Member id.'), limit: { type: 'integer', minimum: 1, maximum: 200 } }, required: ['member_id'], additionalProperties: false },
  },
  {
    name: 'wait_for_message',
    description: 'The same as wait_for_reply with member_id and message_id, kept for existing integrations.',
    inputSchema: { type: 'object', properties: { member_id: id('Recipient member id.'), message_id: id('Durable message receipt id.'), timeout_ms: { type: 'integer', minimum: 1000, maximum: MAX_WAIT_MS, description: 'Default 20000; repeat with the same receipt if timed out.' } }, required: ['member_id', 'message_id'], additionalProperties: false },
  },
  {
    name: 'list_artifacts',
    description: 'Find published agent artifacts in the Squad Library. Returns the newest 20 by default with their links; get_artifact reads one in full. Never executes artifact content.',
    inputSchema: { type: 'object', properties: { member_id: id('Filter by owner.'), query: { type: 'string', maxLength: 500 }, limit: { type: 'integer', minimum: 1, maximum: 100 }, offset: { type: 'integer', minimum: 0, maximum: 100000 } }, additionalProperties: false },
  },
  {
    name: 'get_artifact',
    description: 'Read metadata for one published artifact, including its local preview/download links. Does not read arbitrary workspace files.',
    inputSchema: { type: 'object', properties: { artifact_id: id('Artifact id from list_artifacts.') }, required: ['artifact_id'], additionalProperties: false },
  },
  {
    name: 'list_memories',
    description: 'Search the Squad knowledge library, optionally by member. This operator connection reads memories visible to the person; it is never supplied to a managed Squad member. Returns 20 at a time. A small answer comes whole; a large one has long entries shortened, and says so; read_memory reads one in full. detail:"full" always adds the library\'s members, groups, links, sources and settings, "summary" never does.',
    inputSchema: { type: 'object', properties: { member_id: id('Filter by owner.'), query: { type: 'string', maxLength: 500 }, limit: { type: 'integer', minimum: 1, maximum: 100 }, offset: { type: 'integer', minimum: 0, maximum: 100000 }, detail: { type: 'string', enum: ['summary', 'full'] } }, additionalProperties: false },
  },
  {
    name: 'read_memory',
    description: 'Read one entry from the Squad knowledge library. Read-only operator access; does not edit or share memories.',
    inputSchema: { type: 'object', properties: { memory_id: id('Memory id from list_memories.') }, required: ['memory_id'], additionalProperties: false },
  },
];

TOOLS.push(...MANAGEMENT_TOOLS, ...OWNERSHIP_TOOLS, ...APP_TOOLS);
for (const tool of TOOLS) tool.annotations = toolAnnotations(tool.name);
export const TOOL_NAMES = TOOLS.map((tool) => tool.name);

/** Small JSON-schema subset validator: types, enums, bounds, required, unknown fields. */
export function validateArgs(schema, input, path = 'arguments') {
  const errors = [];
  const check = (node, value, at) => {
    if(node.enum&&!node.enum.includes(value))errors.push(`${at} must be one of ${node.enum.join(', ')}`);
    if (node.anyOf) {
      if (!node.anyOf.some(branch => validateArgs(branch, value, at).length === 0)) errors.push(`${at} must match one of the allowed types`);
      return;
    }
    if (node.type === 'object') {
      if (value === undefined || value === null) value = {};
      if (typeof value !== 'object' || Array.isArray(value)) { errors.push(`${at} must be an object`); return; }
      const properties = node.properties || {};
      for (const key of Object.keys(value)) {
        if (!(key in properties)) { if (node.additionalProperties === false) errors.push(`${at}.${key} is not a known field`); }
        else if (value[key] !== undefined) check(properties[key], value[key], `${at}.${key}`);
      }
      for (const key of node.required || []) {
        if (value[key] === undefined || value[key] === null || value[key] === '') errors.push(`${at}.${key} is required`);
      }
      return;
    }
    if (node.type === 'array') {
      if (!Array.isArray(value)) { errors.push(`${at} must be an array`); return; }
      if (node.maxItems !== undefined && value.length > node.maxItems) errors.push(`${at} has more than ${node.maxItems} items`);
      value.forEach((item, index) => check(node.items || {}, item, `${at}[${index}]`));
      return;
    }
    if (node.type === 'string') {
      if (typeof value !== 'string') { errors.push(`${at} must be a string`); return; }
      if (node.minLength !== undefined && value.trim().length < node.minLength) errors.push(`${at} must not be empty`);
      if (node.maxLength !== undefined && value.length > node.maxLength) errors.push(`${at} is longer than ${node.maxLength} characters`);
      return;
    }
    if (node.type === 'integer' || node.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value) || (node.type === 'integer' && !Number.isInteger(value))) { errors.push(`${at} must be ${node.type === 'integer' ? 'an integer' : 'a number'}`); return; }
      if (node.minimum !== undefined && value < node.minimum) errors.push(`${at} must be at least ${node.minimum}`);
      if (node.maximum !== undefined && value > node.maximum) errors.push(`${at} must be at most ${node.maximum}`);
      return;
    }
    if (node.type === 'boolean' && typeof value !== 'boolean') errors.push(`${at} must be true or false`);
  };
  check(schema, input, path);
  return errors;
}

// ---- stdio framing --------------------------------------------------------

/** Encode one JSON-RPC message in the given framing ('newline' | 'header'). */
export function encodeFrame(message, framing) {
  const encoded = Buffer.from(JSON.stringify(message));
  return framing === 'header'
    ? Buffer.concat([Buffer.from(`Content-Length: ${encoded.length}\r\n\r\n`), encoded])
    : Buffer.concat([encoded, Buffer.from('\n')]);
}

/**
 * Pull every complete frame off `buffer`. Returns `{ frames: [{ body, framing }], rest }`.
 * A frame that starts with a Content-Length header is read by length; anything
 * else is one JSON document per line. Blank lines are skipped.
 */
export function decodeFrames(buffer) {
  const frames = [];
  let rest = buffer;
  for (;;) {
    while (rest.length && (rest[0] === 0x0a || rest[0] === 0x0d || rest[0] === 0x20 || rest[0] === 0x09)) rest = rest.subarray(1);
    if (!rest.length) break;
    if (/^content-length:/i.test(rest.subarray(0, 15).toString())) {
      const headerEnd = rest.indexOf('\r\n\r\n');
      const looseEnd = headerEnd < 0 ? rest.indexOf('\n\n') : -1;
      const end = headerEnd >= 0 ? headerEnd : looseEnd;
      const separator = headerEnd >= 0 ? 4 : 2;
      if (end < 0) break;
      const match = rest.subarray(0, end).toString().match(/content-length:\s*(\d+)/i);
      const size = Number(match?.[1]);
      if (!Number.isFinite(size)) { rest = rest.subarray(end + separator); continue; }
      if (rest.length < end + separator + size) break;
      frames.push({ body: rest.subarray(end + separator, end + separator + size), framing: 'header' });
      rest = rest.subarray(end + separator + size);
      continue;
    }
    const lineEnd = rest.indexOf('\n');
    if (lineEnd < 0) break;
    const body = rest.subarray(0, lineEnd);
    rest = rest.subarray(lineEnd + 1);
    if (body.toString().trim()) frames.push({ body, framing: 'newline' });
  }
  return { frames, rest };
}

/** Choose the protocol version to answer initialize with. */
export function negotiateProtocol(requested) {
  return PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS.at(-1);
}
