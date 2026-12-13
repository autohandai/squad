// The desktop persists conversation rows and folds in new runs and queue results.
// Keep that order for restored chats, notices and old rows without a request id.
import { mergeTranscript } from '../../src/lib/transcript.js';
import { replyWithoutReceipts } from '../../src/lib/member-shaping.js';
import { reconcileQueueMessages } from '../../src/lib/member-queue.js';

export function phoneHistory({ member, saved = [], incoming = [], queue, deviceID, attachmentsForPhone = () => [] }) {
  const byId = new Map(incoming.map(row => [row.id, row]));
  // The desktop may have closed with a turn in progress. Its final server reply wins.
  const rows = saved.map(row => {
    const run = byId.get(row.id);
    return run && row.role === 'agent' && ['loading', 'running'].includes(row.status)
      ? { ...row, ...run } : row;
  });
  const merged = mergeTranscript(rows, incoming, { since: member.conversationStartedAt }).messages;
  const messages = queue ? reconcileQueueMessages({ [member.id]: merged }, { [member.id]: queue }, [member])[member.id] : merged;
  const turns = new Map();
  let unpaired;
  for (const row of messages) {
    if (!row.id || !['user', 'agent'].includes(row.role)) continue;
    const id = row.requestId || (row.role === 'agent' && unpaired) || row.id;
    unpaired = row.role === 'user' && !row.requestId ? id : undefined;
    const turn = turns.get(id) || { id, prompt: '', reply: '', status: 'queued', error: '', at: row.startedAt || row.createdAt || '' };
    if (row.role === 'user') {
      turn.prompt = row.body || '';
      const files = attachmentsForPhone(row.attachments);
      if (files.length) turn.attachments = files;
    } else {
      turn.reply = row.teamProposal ? replyWithoutReceipts(row.body, [row.teamProposal]) || byId.get(row.id)?.body || '' : row.body || '';
      turn.status = row.status === 'loading' ? 'running' : row.status || 'complete';
      turn.error = row.error || '';
    }
    turns.set(id, turn);
  }
  const prefix = `mobile_${deviceID}_`;
  const acknowledgedRequests = [];
  for (const item of queue?.items || []) {
    if (item.clientRequestId?.startsWith(prefix)) acknowledgedRequests.push(item.clientRequestId.slice(prefix.length));
    if (item.status !== 'queued' || (member.conversationStartedAt && item.createdAt < member.conversationStartedAt)) continue;
    const id = `queue-${item.id}`;
    const files = attachmentsForPhone(item.attachments);
    if (!turns.has(id)) turns.set(id, { id, ...(files.length ? { attachments: files } : {}), prompt: item.text || '', reply: item.pauseReason ?? (queue.paused ? queue.pauseReason || 'Queue paused' : ''), status: 'queued', error: '', at: item.createdAt || '' });
  }
  return { messages, turns: [...turns.values()].sort((a, b) => String(a.at).localeCompare(String(b.at))).slice(-60), acknowledgedRequests };
}
