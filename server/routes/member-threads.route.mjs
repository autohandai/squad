// Persisted direct-message reply threads. A thread is an independent work
// lane, never a synthetic member and never the member's main engine session.
import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { readPersistentJson, writePersistentJson } from '../persistent-json.mjs';
import { resolveAttachments } from '../attachments.mjs';
import { insideCheckWorkspace } from '../check-switches.mjs';
import { createThreadFolders, pathInCopy, pathsInProject } from '../thread-folders.mjs';
import { ATTACHMENT_COUNT_LIMIT, attachmentReferences } from '../../src/lib/attachments.js';

export const name = 'member-threads';
const ROUTE = /^\/api\/members\/([^/]+)\/threads(?:\/([^/]+)(?:\/(messages|stop|changes|accept|discard|update))?)?$/;
const stamp = () => new Date().toISOString();
const problem = (message, status = 400) => Object.assign(new Error(message), { status });
let state, file, bridge, folders, queue = Promise.resolve();
const launches = new Map();
// Work on a thread's own copy of the project (ADR-0346), one step at a time
// per thread: measuring what a turn changed never overlaps the next turn,
// an Accept or a Discard.
const folderSteps = new Map();
function folderStep(id, work) {
  const next = (folderSteps.get(id) || Promise.resolve()).catch(() => {}).then(work);
  folderSteps.set(id, next);
  return next.finally(() => { if (folderSteps.get(id) === next) folderSteps.delete(id); });
}
const IDLE_COPY_MS = 3 * 24 * 60 * 60 * 1000;

// Hold the thread mutation lock while a selected snapshot is copied/merged,
// so a new reply cannot begin between the live-work check and the save.
export async function withMemberThreads(memberId, operation) {
  await refreshRuns();
  const next = queue.then(() => operation(structuredClone(state.threads.filter(thread => thread.memberId === memberId))));
  queue = next.catch(() => {});
  return next;
}

export async function removeMemberThread(memberId, id) {
  let copy = null;
  const removed = await mutate(() => {
    const thread = state.threads.find(item => item.id === id && item.memberId === memberId);
    if (!thread) return false;
    if (launches.has(id) || thread.messages.some(message => message.status === 'loading')) throw problem('Stop this working thread before deleting it. Other work will keep running.', 409);
    if (folderSteps.has(id) || thread.folder?.unmeasured) throw problem('This thread is saving its changes. Try again in a moment.', 409);
    if (thread.folder?.unread) throw problem(`This thread's changes could not be read. Open it to try again or discard them.`, 409);
    if (thread.folder?.changes) throw problem(`This thread has changes to ${basename(thread.folder.root)} you haven't accepted. Open it and accept or discard them first.`, 409);
    copy = thread.folder || null;
    for (const creationId of new Set([thread.creationId || "", ...(thread.creationIds || [])])) state.deleted.push({ id, memberId, rootId: thread.parentMessageId, creationId });
    state.threads = state.threads.filter(item => item !== thread);
    return true;
  });
  if (copy) void folders.remove(copy).catch(error => bridge.logEvent(bridge.SEVERITY.WARN, `Reply thread copy was not removed: ${error.message}`));
  return removed;
}

async function mutate(change) {
  const next = queue.then(async () => {
    const previous = structuredClone(state);
    try {
      const result = await change(state);
      await writePersistentJson(file, state);
      bridge.emit('member-threads.changed', {});
      return structuredClone(result);
    } catch (error) { state = previous; throw error; }
  });
  queue = next.catch(() => {});
  return next;
}

function threadFor(memberId, id) {
  const thread = state.threads.find(item => item.id === id && item.memberId === memberId);
  if (!thread) throw problem('This reply thread does not exist.', 404);
  return thread;
}

/** What a window needs about the copy; its commits and Zit ids stay on the bridge. */
function publicFolder(thread) {
  const { folder } = thread;
  if (!folder) return null;
  return { engine: folder.engine, project: basename(folder.root), root: folder.root, path: folder.path, changes: folder.changes, conflicts: folder.conflicts, clash: folder.clash || [], missing: folder.missing, unread: folder.unread || '' };
}

function publicThread(thread) {
  return { ...thread, folder: publicFolder(thread), measuring: folderSteps.has(thread.id) || Boolean(thread.folder?.unmeasured), working: thread.messages.some(message => message.status === 'loading'), replyCount: thread.messages.filter(message => message.role === 'agent' && message.status === 'complete' && !message.empty && message.body.trim()).length };
}

function settle(thread, run, message) {
  if (!run?.finishedAt || message.status !== 'loading') return false;
  message.status = run.status === 'completed' ? 'complete' : run.status === 'stopped' ? 'stopped' : 'error';
  // A path the member named is one the person can open: the project's, not the copy's.
  message.body = pathsInProject(thread.folder, run.reply).trim().slice(0, 16000);
  message.empty = !message.body;
  if (!message.body) message.body = run.status === 'completed' ? 'Finished without reply text. Open the run in Execution to inspect the work.' : `This work ${run.status === 'stopped' ? 'was stopped' : 'could not finish'}. You can send a follow-up to retry.`;
  message.completedAt = run.finishedAt;
  if (run.effectiveModel) message.effectiveModel = run.effectiveModel;
  if (run.routing) message.routing = run.routing;
  // Saved with the reply: until the copy is read, this thread may hold work nobody has seen.
  if (thread.folder) thread.folder.unmeasured = true;
  thread.updatedAt = stamp();
  return true;
}

async function refreshRuns() {
  if (!state.threads.some(thread => thread.messages.some(message => message.status === 'loading' && bridge.runs.get(message.runId)?.finishedAt))) return;
  const settled = await mutate(() => state.threads.filter(thread => thread.messages.filter(message => settle(thread, bridge.runs.get(message.runId), message)).length && thread.folder).map(thread => thread.id));
  for (const id of settled) void measure(id);
}

/** Save what a finished turn changed in the thread's copy. */
function measure(id) {
  return folderStep(id, async () => {
    const thread = state.threads.find(item => item.id === id);
    if (!thread?.folder || launches.has(id) && thread.messages.some(message => message.status === 'loading')) return;
    const folder = await folders.inspect(thread.folder, thread.messages.filter(message => message.role === 'agent' && message.body).at(-1)?.body);
    await saveFolder(id, { ...folder, unmeasured: false, unread: '' });
  }).catch(async error => {
    bridge.logEvent(bridge.SEVERITY.ERROR, `Reply thread changes could not be read: ${error.message}`);
    await mutate(() => { const folder = state.threads.find(item => item.id === id)?.folder; if (folder) Object.assign(folder, { unmeasured: false, unread: error.message }); return null; });
  }).catch(error => bridge.logEvent(bridge.SEVERITY.ERROR, `Reply thread could not be saved: ${error.message}`));
}

const saveFolder = (id, folder) => mutate(() => {
  const thread = state.threads.find(item => item.id === id);
  if (!thread) return null;
  if (folder) thread.folder = folder; else delete thread.folder;
  return null;
});

export async function init(ctx) {
  bridge = ctx; file = join(ctx.squadStateDir, 'member-threads.json');
  state = await readPersistentJson(file, { version: 1, threads: [] });
  if (state?.version !== 1 || !Array.isArray(state.threads)) throw new Error('Saved reply threads are damaged; the original file has been kept.');
  state.deleted = Array.isArray(state.deleted) ? state.deleted : [];
  folders = createThreadFolders({ home: ctx.homeDir || homedir(), zitPath: ctx.zitPath, log: message => ctx.logEvent(ctx.SEVERITY.WARN ?? ctx.SEVERITY.ERROR, `Reply thread copy: ${message}`) });
  let recovered = false;
  for (const thread of state.threads) for (const message of thread.messages) {
    if (message.status !== 'loading') continue;
    recovered = true;
    if (thread.folder) thread.folder.unmeasured = true;
    if (!settle(thread, ctx.runs.get(message.runId), message)) {
      message.status = 'error'; message.body = 'Squad restarted while this thread was working. Your messages are saved; send a follow-up to continue.'; message.completedAt = stamp();
    }
  }
  if (recovered) await writePersistentJson(file, state);
  // Work a restart cut short is measured again, and copies nobody has used
  // for three days go when they hold no changes. Neither delays the start.
  setTimeout(() => {
    for (const thread of state.threads) {
      if (!thread.folder) continue;
      void measure(thread.id).then(() => folderStep(thread.id, async () => {
        const current = state.threads.find(item => item.id === thread.id);
        if (!current?.folder || current.folder.changes || current.folder.unread || launches.has(current.id) || Date.now() - Date.parse(current.updatedAt) < IDLE_COPY_MS) return;
        await folders.remove(current.folder);
        await saveFolder(current.id, null);
      })).catch(error => ctx.logEvent(ctx.SEVERITY.ERROR, `Reply thread copy could not be tidied: ${error.message}`));
    }
  }, 5000).unref();
  ctx.events.on('run.finished', () => { void refreshRuns().catch(error => ctx.logEvent(ctx.SEVERITY.ERROR, `Reply thread result could not be saved: ${error.message}`)); });
}

/** What the member is told about its copy. */
function folderNote(thread, workspace) {
  const { folder } = thread;
  if (!folder) return '';
  return `\n\nYou are working in this thread's own copy of the project at ${pathInCopy(folder, workspace)}. It started as the project folder ${workspace} is now, uncommitted edits included. Work only in the copy: use it wherever this conversation names a path in ${folder.root}, and do not change ${folder.root} itself. The person reviews your changes in this thread and accepts them into the project folder. Do not commit, push or open a pull request unless they ask; if they do, create a branch first and commit only your own changes.${folder.missing.length ? ` These dependency folders were not copied: ${folder.missing.slice(0, 10).join(', ')}. Install them in the copy if you need them.` : ''}${folder.conflicts.length ? ` These files have conflict markers from the project folder's newer edits; resolve them: ${folder.conflicts.join(', ')}.` : ''}`;
}

/** The copy this turn uses. A project that can't have one is used directly, and the thread says why. */
async function folderFor(threadId, memberId, workspace, own) {
  return folderStep(threadId, async () => {
    const thread = structuredClone(threadFor(memberId, threadId));
    // Changes waiting for the person stay in their copy whatever the setting says now.
    if (!own && !thread.folder?.changes && !thread.folder?.unread) {
      if (thread.folder) await folders.remove(thread.folder);
      await mutate(() => { const current = threadFor(memberId, threadId); delete current.folder; current.shared = ''; return null; });
      return null;
    }
    let result;
    // A check never adds refs or worktrees to the repository it runs from. Always false in the app.
    try { result = insideCheckWorkspace(workspace) ? { reason: 'a check runs from it' } : await folders.prepare({ id: threadId, workspace, folder: thread.folder || null, intent: thread.messages.filter(message => message.role === 'user').at(-1)?.body || thread.root.body }); }
    catch (error) {
      // Never move work the person hasn't accepted out from under them.
      if (error.status || thread.folder) throw error;
      bridge.logEvent(bridge.SEVERITY.ERROR, `Reply thread copy could not be made: ${error.message}`);
      result = { reason: 'a copy could not be made' };
    }
    await mutate(() => {
      const current = threadFor(memberId, threadId);
      if (result.folder) { current.folder = { ...result.folder, clash: [], unmeasured: false, unread: '' }; delete current.shared; } else { delete current.folder; current.shared = result.reason; }
      return null;
    });
    return result.folder || null;
  });
}

function threadPrompt(thread) {
  const history = thread.messages.filter(message => message.role === 'user' || message.status === 'complete').slice(-24);
  return `Work in this independent reply thread. The main conversation and other threads may be working in parallel; do not claim their results or change their state. Reply to the latest message and carry its work through to completion. Use your ordinary Squad tools and saved permissions.\n\nOriginal message (${thread.root.role}):\n${thread.root.body}\n\nThread conversation:\n${history.map(message => `${message.role === 'user' ? 'Person' : 'You'}: ${message.body}`).join('\n\n')}`;
}

async function launch(memberId, threadId, replyId, input) {
  try {
    const access = await bridge.agentChannelActions.memberAccess(memberId);
    if (!access?.agent || access.removed) throw problem('This member is no longer available.', 409);
    const workspace = await bridge.cleanWorkspace(input.workspace || access.agent.workspace);
    if (threadFor(memberId, threadId).stopRequested) return;
    const folder = await folderFor(threadId, memberId, workspace, input.ownCopy !== false);
    if (threadFor(memberId, threadId).stopRequested) return;
    const thread = structuredClone(threadFor(memberId, threadId));
    const run = await bridge.startRun({
      agentId: memberId, agent: access.agent, profile: access.profile || '', workspace,
      // The member keeps its saved folder, permissions and profile; only where the
      // engine runs changes (server.mjs `inThreadCopy`).
      ...(folder ? { _threadFolder: { root: folder.root, path: folder.path } } : {}),
      prompt: threadPrompt(thread) + folderNote(thread, workspace), title: thread.messages.filter(message => message.role === 'user').at(-1)?.body,
      mode: 'prompt', policy: access.agent.launch?.policy || 'yes',
      ephemeralSession: true, resumeSession: false, memberThreadId: threadId,
      requestId: replyId,
      attachments: attachmentReferences([...new Map([...(thread.root.attachments || []), ...thread.messages.flatMap(message => message.attachments || [])].map(file => [file.id, file])).values()].slice(-ATTACHMENT_COUNT_LIMIT)),
    });
    if (threadFor(memberId, threadId).stopRequested) await bridge.stopRun(run.id, 'stopped this reply thread');
    await mutate(() => {
      const current = threadFor(memberId, threadId);
      const message = current.messages.find(item => item.id === replyId);
      message.runId = run.id;
      return settle(current, bridge.runs.get(run.id), message);
    }).then(settled => { if (settled && folder) void measure(threadId); });
  } catch (error) {
    await mutate(() => {
      const thread = threadFor(memberId, threadId);
      const message = thread.messages.find(item => item.id === replyId);
      message.status = 'error'; message.body = error.message || 'This reply could not start.'; message.completedAt = stamp();
    });
  } finally {
    await mutate(() => {
      const thread = state.threads.find(item => item.id === threadId && item.memberId === memberId);
      if (!thread?.stopRequested) return null;
      for (const message of thread.messages.filter(message => message.status === 'loading')) {
        message.status = 'stopped'; message.body = message.body || 'Stopped before this reply finished.'; message.completedAt = stamp();
      }
      return null;
    });
  }
}

export async function handle(req, res, url, ctx) {
  const match = url.pathname.match(ROUTE);
  if (!match) return false;
  try {
    const memberId = decodeURIComponent(match[1]), id = match[2] && decodeURIComponent(match[2]), action = match[3];
    if (!/^[a-zA-Z0-9_-]{1,120}$/.test(memberId)) throw problem('Invalid member identity.');
    await refreshRuns();
    let data, status = 200;
    if (!id && req.method === 'GET') data = { threads: state.threads.filter(thread => thread.memberId === memberId).map(thread => { const { messages: _messages, ...summary } = publicThread(thread); return { ...summary, root: { ...summary.root, body: summary.root.body.slice(0, 200) } }; }) };
    else if (!id && req.method === 'POST') {
      const { root, creationId = '' } = await ctx.readBody(req);
      if (typeof creationId !== 'string' || creationId.length > 128) throw problem('Invalid thread creation request.');
      if (!root?.id || String(root.id).length > 200 || !['user', 'agent'].includes(root.role) || !String(root.body || '').trim() || String(root.body).length > 16000) throw problem('Choose a message with 1–16000 characters to reply to.');
      const threadId = `dm-${createHash('sha256').update(JSON.stringify([memberId, root.id, ...(creationId ? [creationId] : [])])).digest('hex').slice(0, 32)}`;
      const attachments = attachmentReferences(await resolveAttachments(ctx.squadStateDir, root.attachments || []));
      data = await mutate(() => {
        if (state.deleted.some(item => item.memberId === memberId && item.rootId === root.id && (!creationId || item.creationId === creationId))) throw problem('This reply thread was deleted. Use Reply on the message to start another.', 410);
        const previous = state.threads.find(thread => thread.parentMessageId === root.id && thread.memberId === memberId);
        if (previous) { previous.creationIds = [...new Set([...(previous.creationIds || []), creationId])]; return publicThread(previous); }
        if (state.threads.filter(thread => thread.memberId === memberId).length >= 200) throw problem('This member has reached the limit of 200 reply threads.', 409);
        const now = stamp();
        const thread = { id: threadId, memberId, creationId, parentMessageId: String(root.id), root: { id: String(root.id), role: root.role, body: String(root.body).trim(), authorName: String(root.authorName || '').slice(0, 120), attachments }, messages: [], createdAt: now, updatedAt: now };
        state.threads.push(thread); return publicThread(thread);
      }); status = 201;
    } else if (id && !action && req.method === 'GET') data = publicThread(threadFor(memberId, id));
    else if (id && !action && req.method === 'DELETE') data = { removed: await removeMemberThread(memberId, id) };
    else if (id && action === 'messages' && req.method === 'POST') {
      const body = await ctx.readBody(req), text = String(body.text || '').trim();
      if (!text || text.length > 8000) throw problem('A reply must contain 1–8000 characters.');
      const requestId = String(body.requestId || randomUUID()).slice(0, 120);
      const attachments = attachmentReferences(await resolveAttachments(ctx.squadStateDir, body.attachments || []));
      const replyId = `reply-${createHash('sha256').update(JSON.stringify([id, requestId])).digest('hex').slice(0, 32)}`;
      let start = false;
      data = await mutate(() => {
        const thread = threadFor(memberId, id);
        const previous = thread.messages.find(message => message.id === replyId);
        if (previous) {
          if (thread.messages.find(message => message.id === `${replyId}-user`)?.body !== text) throw problem('This request was already used for a different reply.', 409);
          if (JSON.stringify(thread.messages.find(message => message.id === `${replyId}-user`)?.attachments || []) !== JSON.stringify(attachments)) throw problem('This request was already used with different attachments.', 409);
          return publicThread(thread);
        }
        if (thread.messages.some(message => message.status === 'loading')) throw problem('This thread is working. Other threads can work independently.', 409);
        if (thread.messages.length >= 200) throw problem('This thread has reached 200 messages; start another reply thread.', 409);
        const now = stamp();
        thread.stopRequested = false;
        thread.messages.push({ id: `${replyId}-user`, role: 'user', body: text, attachments, status: 'complete', createdAt: now }, { id: replyId, role: 'agent', body: '', status: 'loading', runId: '', createdAt: now });
        thread.updatedAt = now; start = true; return publicThread(thread);
      });
      if (start) {
        const pending = launch(memberId, id, replyId, body).catch(error => ctx.logEvent(ctx.SEVERITY.ERROR, `Reply thread failed: ${error.message}`)).finally(() => launches.delete(id));
        launches.set(id, pending);
      }
      status = 202;
    } else if (id && action === 'stop' && req.method === 'POST') {
      const thread = threadFor(memberId, id);
      const loading = thread.messages.filter(message => message.status === 'loading');
      await mutate(() => { threadFor(memberId, id).stopRequested = true; return null; });
      await launches.get(id);
      await Promise.all(loading.map(message => ctx.stopRun(message.runId, 'stopped this reply thread')));
      await refreshRuns(); data = publicThread(threadFor(memberId, id));
    } else if (id && action === 'changes' && req.method === 'GET') {
      const { folder } = threadFor(memberId, id);
      data = folder ? { ...publicFolder({ folder }), ...await folders.patch(folder) } : { changes: null, patch: '', truncated: false };
    } else if (id && ['accept', 'discard', 'update'].includes(action) && req.method === 'POST') {
      threadFor(memberId, id);
      data = await folderStep(id, async () => {
        const thread = structuredClone(threadFor(memberId, id));
        if (launches.has(id) || thread.messages.some(message => message.status === 'loading')) throw problem('This thread is working. Stop it or wait for it to finish first.', 409);
        if (!thread.folder) throw problem('This thread has no changes waiting.', 409);
        if (action === 'discard') { await folders.remove(thread.folder); await saveFolder(id, null); }
        else if (action === 'update') await saveFolder(id, { ...(await folders.update(thread.folder)).folder, clash: [], unread: '' });
        else {
          const since = Date.now();
          let accepted;
          // The sheet offers to have the member resolve a clash, also after a reload.
          try { accepted = await folders.accept(thread.folder); }
          catch (error) { if (error.clash) await saveFolder(id, { ...thread.folder, clash: error.clash }); throw error; }
          await saveFolder(id, { ...accepted.folder, clash: [], unread: '' });
          if (accepted.files.length) void Promise.resolve(ctx.recordMemberFiles?.({ memberId, roots: [accepted.folder.root], since })).catch(error => ctx.logEvent(ctx.SEVERITY.ERROR, `Accepted files were not recorded: ${error.message}`));
        }
        return null;
      });
      data = publicThread(threadFor(memberId, id));
    } else throw problem('This reply thread operation is unavailable.', 405);
    ctx.json(res, status, { success: true, data });
  } catch (error) { ctx.json(res, error.status || 500, { success: false, error: error.message, ...(error.conflicts ? { conflicts: error.conflicts } : {}) }); }
  return true;
}
