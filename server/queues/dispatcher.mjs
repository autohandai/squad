// Runs queued follow-ups one at a time per member (ADR-0111).
//
// The dispatcher never launches a harness itself: `executeTurn` is the same
// bridge-owned turn goals use (server.mjs `executeChatTurn`), and the turn is
// registered as an active chat so presence shows Working, the member stop
// route aborts it, and the project observer defers to it.
//
// A member gets its next item only when it is free: no browser-owned chat in
// flight, no busy warm session, no live run, no running goal, not on a break,
// and its queue not paused. Anything else keeps the item queued; nothing is
// ever dropped or re-sent silently.

import { withoutAsks } from '../mobile/offers.mjs';
import { queuedWords } from "../memory/owner-turn.mjs";
import { BREAK_PAUSE_REASON, STOP_PAUSE_REASON, publicItem } from "./store.mjs";

const POLL_MS = 1000;
const CHAT_STATUS = { done: "completed", cancelled: "stopped", failed: "failed" };

export class QueueDispatcher {
  constructor({ store, executeTurn, isMemberBusy, canRun = async () => true, availability, registerChat, emit = () => {}, cleanResult = (result) => result, now = () => Date.now() }) {
    this.store = store; this.executeTurn = executeTurn; this.isMemberBusy = isMemberBusy; this.availability = availability;
    this.canRun = canRun;
    this.registerChat = registerChat; this.emit = emit; this.cleanResult = cleanResult; this.now = now;
    this.workers = new Map();
    this.directTurns = new Set();
    this.admissions = new Map();
    this.timer = null;
    this.ticking = false;
    this.stopped = false;
  }

  at() { return new Date(this.now()).toISOString(); }

  // All ordinary DM entry points share admission, including different windows.
  // Reserve before handing a direct turn back to its caller; serialize the
  // asynchronous busy check so two callers cannot both observe an idle member.
  async admit(payload) {
    await this.store.ready;
    const memberId = String(payload.agentId || payload.agent?.id || '').trim();
    const previous = this.admissions.get(memberId) || Promise.resolve();
    let unlock;
    const pending = new Promise(resolve => { unlock = resolve; });
    this.admissions.set(memberId, pending);
    await previous;
    try {
      if (this.stopped) throw Object.assign(new Error('The queue dispatcher is stopping.'), { status: 503 });
      if (this.directTurns.has(memberId) || this.workers.has(memberId) || this.store.nextQueued(memberId) || await this.isMemberBusy(memberId)) {
        const item = await this.store.enqueue(payload);
        this.emit('queue.enqueued', { memberId, itemId: item.id, text: item.text.slice(0, 140) });
        this.schedule();
        return { item };
      }
      this.directTurns.add(memberId);
      let released = false;
      return { release: () => {
        if (released) return;
        released = true;
        this.directTurns.delete(memberId);
        this.schedule();
      } };
    } finally {
      unlock();
      if (this.admissions.get(memberId) === pending) this.admissions.delete(memberId);
    }
  }

  /** Subscribe to the bus events that can free a member, and poll while work waits. */
  attach(events) {
    for (const name of ["chat.finished", "run.finished", "member.stopped", "goal.finished", "member.availability"]) events.on(name, () => this.schedule());
    this.schedule();
  }

  close() {
    this.stopped = true;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
  }

  schedule() {
    if (this.stopped) return;
    setImmediate(() => this.tick().catch((error) => console.error(`queue dispatch failed: ${error?.message || error}`)));
  }

  async tick() {
    if (this.ticking || this.stopped) return;
    this.ticking = true;
    try {
      await this.store.ready;
      const waiting = new Set([...this.store.items.values()].filter((item) => item.status === "queued").map((item) => item.memberId));
      for (const memberId of waiting) {
        if (this.workers.has(memberId) || this.directTurns.has(memberId) || this.admissions.has(memberId)) continue;
        const item = this.store.nextRunnable(memberId);
        if (!item) continue;
        if ((await this.availability?.get(memberId, item.launch?.agent || {}))?.onBreak) continue;
        if (await this.isMemberBusy(memberId)) continue;
        if (this.directTurns.has(memberId) || this.admissions.has(memberId)) continue;
        if (item.status !== "queued") continue;
        if (!await this.canRun(item)) { await this.store.cancel(item.id); continue; }
        if (!this.directTurns.has(memberId) && !this.admissions.has(memberId) && this.store.nextRunnable(memberId) === item) this.run(item);
      }
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      // Busy state in the session pool changes without an event; a slow poll
      // while anything waits keeps the queue honest without burning CPU.
      if (waiting.size) { this.timer = setTimeout(() => { this.timer = null; this.schedule(); }, POLL_MS); this.timer.unref?.(); }
    } finally { this.ticking = false; }
  }

  /** Cancel the running item of a member (if any) and pause its queue. */
  async stop(memberId, reason = STOP_PAUSE_REASON) {
    const worker = this.workers.get(memberId);
    const running = this.store.runningFor(memberId);
    if (running) await this.store.cancel(running.id);
    await this.store.setPaused(memberId, true, reason);
    worker?.controller.abort();
    return { cancelled: running ? running.id : null };
  }

  /** Abort only the selected item; a later worker is never affected. */
  async cancelItem(id, { pause = true } = {}) {
    const item = await this.store.get(id);
    const worker = this.workers.get(item.memberId);
    const selected = worker?.itemId === id ? worker : null;
    if (selected) selected.keepQueueRunning = !pause;
    const cancelled = await this.store.cancel(id);
    if (selected) {
      if (pause) await this.store.setPaused(item.memberId, true, STOP_PAUSE_REASON);
      selected.controller.abort();
    } else if (item.status === "cancelled") {
      this.emit("queue.finished", { memberId: item.memberId, itemId: item.id, clientRequestId: item.clientRequestId, status: item.status, preview: "Cancelled before starting." });
    }
    this.schedule();
    return cancelled;
  }

  run(item) {
    const memberId = item.memberId;
    if (this.workers.has(memberId)) return;
    const controller = new AbortController();
    const worker = { controller, itemId: item.id, done: null };
    this.workers.set(memberId, worker);
    worker.done = (async () => {
      let unregister = () => {};
      const startedAt = this.now();
      try {
        unregister = this.registerChat?.(memberId, controller) || unregister;
        await this.store.transition(item, { status: "running", startedAt: this.at(), error: "" });
        if (controller.signal.aborted || item.status !== "running") return;
        this.emit("queue.started", { memberId, itemId: item.id, text: item.text.slice(0, 140) });
        const result = this.cleanResult(await this.executeTurn({ ...item.launch, ...queuedWords(item), agentId: memberId, requestId: `queue-${item.id}`, mode: "prompt", prompt: item.text, attachments: item.attachments || [], resumeSession: true }, {
          signal: controller.signal,
          onEvent: (event, data) => {
            if (item.status !== "running") return;
            if (event === "progress" && data?.items?.length) {
              item.progress = { items: data.items, summary: String(data.summary || ""), outcome: "" }; item.updatedAt = this.at();
              this.store.saveSoon();
            }
          },
        }));
        if (item.status !== "running") return;
        if (result?.declined) {
          await this.store.transition(item, { status: "failed", error: String(result.reply || "The member declined this follow-up."), finishedAt: this.at() });
          await this.store.setPaused(memberId, true, result.reason === "break" ? BREAK_PAUSE_REASON : `The member declined the follow-up. ${String(result.reply || "")}`.trim());
          return;
        }
        await this.store.transition(item, {
          status: "done", finishedAt: this.at(), reply: String(result?.reply || "").slice(0, 16000),
          progress: result?.progress ? { ...result.progress, outcome: "completed" } : item.progress ? { ...item.progress, outcome: "completed" } : null,
          result: { workspace: result?.workspace || item.workspace, transport: result?.transport || "", effectiveModel: result?.effectiveModel || null, routing: result?.routing || null, durationMs: Number(result?.durationMs) || (this.now() - startedAt), command: result?.command || "", startedAt: result?.startedAt || item.startedAt, completedAt: result?.completedAt || this.at(), channelActions: (Array.isArray(result?.channelActions) ? result.channelActions : []).filter((action) => action?.type === "profile").slice(0, 5) },
        });
      } catch (error) {
        // Eligibility may have preceded a conversation swap or installation.
        // Registration is synchronous: refuse before changing the item and
        // let the next tick retry after that reservation has been released.
        if (item.status === "queued" && (error.code === "MEMBER_CONVERSATION_CHANGE" || error.status === 503)) return;
        if (item.status === "queued") {
          await this.store.transition(item, { status: "failed", finishedAt: this.at(), error: error.message || String(error) });
          await this.store.setPaused(memberId, true, "The queued work could not start. Review its error before continuing.");
        }
        if (item.status === "running") {
          if (controller.signal.aborted) {
            const onBreak = Boolean((await this.availability?.get(memberId, item.launch?.agent || {}).catch(() => null))?.onBreak);
            await this.store.transition(item, { status: "cancelled", finishedAt: this.at(), error: onBreak ? "Cancelled because the member went on a break." : "Stopped by you." });
            await this.store.setPaused(memberId, true, onBreak ? BREAK_PAUSE_REASON : STOP_PAUSE_REASON);
          } else {
            const message = error?.reply || error?.message || String(error);
            await this.store.transition(item, { status: "failed", finishedAt: this.at(), error: message });
            // A failure pauses the queue so a person reads the cause before the
            // next follow-up builds on it (ADR-0066's "pause for attention").
            // An automatic retry that fails again just stays failed (ADR-0274).
            if (!item.automaticRetry || error?.reason === "break") await this.store.setPaused(memberId, true, error?.reason === "break" ? BREAK_PAUSE_REASON : `The previous follow-up failed: ${message.slice(0, 200)}`);
          }
        } else if (controller.signal.aborted && item.status === "cancelled" && !worker.keepQueueRunning && !this.store.memberState(memberId).paused) {
          await this.store.setPaused(memberId, true, STOP_PAUSE_REASON);
        }
      } finally {
        unregister();
        this.workers.delete(memberId);
        if (item.status !== "queued") {
          const snapshot = publicItem(item);
          this.emit("queue.finished", { memberId, itemId: item.id, clientRequestId: item.clientRequestId, status: item.status, preview: withoutAsks(item.reply || item.error).slice(0, 140) });
          // A cancelled item is a stopped chat: the person stopped it, so it
          // is not "could not reply" (ADR-0295).
          this.emit("chat.finished", { memberId, status: CHAT_STATUS[item.status] || "failed", channelId: "", preview: withoutAsks(item.reply || item.error).slice(0, 140), queueItemId: item.id, queueItem: snapshot });
        }
        this.schedule();
      }
    })();
  }
}
