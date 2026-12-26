// Durable per-member follow-up queues (ADR-0111). State lives in
// `<squadStateDir>/queues.json`, written atomically; the browser's list above
// the composer is a view of this file, never the source of truth.
//
// An item is one message the person sent while the member was busy. The
// dispatcher (./dispatcher.mjs) runs items strictly in order, one at a time,
// as bridge-owned turns. Restart recovery mirrors ADR-0066: a running item is
// marked failed with the interruption explanation and is never re-sent, and that
// member's queue stays paused until the person resumes it. Messages the person
// typed that never started run when the bridge is back (ADR-0300).

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { stampWords } from "../memory/owner-turn.mjs";
import { readPersistentJson, writePersistentJson } from "../persistent-json.mjs";
import { noteChange } from "../changes.mjs";

export const QUEUE_STATUSES = ["queued", "running", "done", "failed", "cancelled"];
// The only moves an item makes (ADR-0295). done, failed and cancelled are
// final: a late result never rewrites a cancelled item.
const QUEUE_MOVES = { queued: ["running", "failed", "cancelled"], running: ["done", "failed", "cancelled"], done: [], failed: [], cancelled: [] };
export function canMoveQueueItem(from, to) { return Boolean(QUEUE_MOVES[from]?.includes(to)); }
const isFinished = (status) => QUEUE_MOVES[status]?.length === 0;
// Finished items stay for the conversation and for receipt dedupe, but not
// forever: 30 days (the phone receipt window, ADR-0294) and 200 per member.
const FINISHED_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const FINISHED_KEEP_PER_MEMBER = 200;
const PROGRESS_SAVE_MS = 1000;
export const RESTART_REASON = "This follow-up was interrupted when Squad restarted. No final update was received. Queue it again to continue.";
export const RESTART_PAUSE_REASON = "The bridge restarted. Resume the queue when you are ready to continue.";
/** A follow-up waiting longer than this across a restart asks before it runs (ADR-0300). */
export const STALE_QUEUE_MS = 24 * 60 * 60 * 1000;
export const STALE_PAUSE_REASON = "A follow-up here waited more than a day while Squad was closed. Resume the queue to run it.";
export const STOP_PAUSE_REASON = "Stopped by you. Resume the queue to continue.";
export const BREAK_PAUSE_REASON = "Member is on a break. End the break, then resume the queue.";
const MAX_TEXT = 60_000;
const MAX_ATTACHMENTS = 20;

function fail(message, status = 400) { return Object.assign(new Error(message), { status }); }
function idOf(value) { return String(value || "").trim(); }

// The launch payload is what the browser sends with a chat; it is kept so the
// dispatcher can run the item with the same profile, workspace and policy.
// Secrets never belong in it, and the public item never carries it at all.
export function privateLaunch(payload) {
  const scrub = (value) => {
    if (Array.isArray(value)) return value.map(scrub);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) => !/(?:api.?key|token|secret|password|authorization|credentials|^env$)/i.test(key)).map(([key, item]) => [key, scrub(item)]));
  };
  const keys = ["_teamDepth", "teamMessage", "workTaskId", "agentId", "agent", "squadMembers", "workspace", "profile", "model", "effort", "access", "policy", "transport", "timeoutMs", "canvasDir", "canvasId", "channelId", "threadId", "channel", "conversationContext"];
  return scrub(Object.fromEntries(keys.filter((key) => payload[key] !== undefined).map((key) => [key, payload[key]])));
}

export function publicItem(record) {
  const { launch, typed: _typed, pasted: _pasted, ...item } = record;
  return structuredClone(item);
}

function attachmentReferences(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_ATTACHMENTS).map((entry) => {
    if (typeof entry === "string") return { id: entry.slice(0, 200) };
    if (!entry || typeof entry !== "object") return null;
    return { id: idOf(entry.id).slice(0, 200), name: String(entry.name || "").slice(0, 200), kind: String(entry.kind || entry.type || "").slice(0, 40), ...(entry.mime ? { mime: String(entry.mime).slice(0, 160) } : {}), ...(entry.size ? { size: Number(entry.size) || 0 } : {}), ...(entry.url ? { url: `/api/attachments/${idOf(entry.id)}` } : {}), ...(entry.previewUrl ? { previewUrl: `/api/attachments/${idOf(entry.id)}/preview` } : {}) };
  }).filter((entry) => entry && entry.id);
}

export class QueueStore {
  constructor({ squadStateDir, now = () => Date.now() }) {
    this.filename = join(squadStateDir, "queues.json");
    this.now = now;
    this.items = new Map();
    this.members = new Map();
    // Only a new request from the paired phone can enter a restart-held queue.
    // Reloading or replaying a receipt never grants that request another turn.
    this.freshPhoneMessages = new WeakMap();
    this.context = new Map();
    this.writing = Promise.resolve();
    this.ready = this.load();
  }

  at() { return new Date(this.now()).toISOString(); }

  async load() {
    const saved = await readPersistentJson(this.filename, { version: 1, items: [], members: {}, context: {} });
    let changed = false;
    const interrupted = new Set();
    for (const record of Array.isArray(saved.items) ? saved.items : []) {
      if (!record?.id || !record.memberId) continue;
      if (record.status === "running") {
        // The previous process died with this turn in flight; nothing came
        // back and re-sending it silently is not this module's call.
        Object.assign(record, { status: "failed", error: RESTART_REASON, interrupted: true, finishedAt: this.at(), updatedAt: this.at() });
        interrupted.add(record.memberId); changed = true;
      }
      this.items.set(record.id, record);
    }
    for (const [memberId, record] of Object.entries(saved.members || {})) {
      if (!memberId || !record || typeof record !== "object") continue;
      this.members.set(memberId, { paused: Boolean(record.paused), pauseReason: String(record.pauseReason || ""), updatedAt: String(record.updatedAt || "") });
    }
    // Follow-ups the person typed that never started run when the computer is
    // back (ADR-0300). A member waits for a person when a turn was interrupted,
    // so what waits behind it isn't built on half-done work; when anything
    // waiting was not typed by the person (an automation, another member, an
    // assigned task); or when one has waited so long its words may be out of
    // date. A waiting automatic retry (ADR-0274) is not work a person queued.
    const waiting = [...this.items.values()].filter((item) => item.status === "queued" && !item.automaticRetry);
    const untyped = new Set(waiting.filter((item) => !item.typedByPerson || item.workTaskId).map((item) => item.memberId));
    const stale = new Set(waiting.filter((item) => this.now() - Date.parse(item.createdAt) > STALE_QUEUE_MS).map((item) => item.memberId));
    for (const memberId of new Set([...interrupted, ...untyped, ...stale])) {
      const member = this.members.get(memberId) || { paused: false, pauseReason: "", updatedAt: "" };
      if (!member.paused) {
        this.members.set(memberId, { paused: true, pauseReason: interrupted.has(memberId) || untyped.has(memberId) ? RESTART_PAUSE_REASON : STALE_PAUSE_REASON, updatedAt: this.at() }); changed = true;
      }
    }
    for (const [memberId, record] of Object.entries(saved.context || {})) if (memberId && record && typeof record === "object") this.context.set(memberId, record);
    if (changed) await this.save();
  }

  /** Drops finished items past their age or their member's count, oldest first. */
  prune() {
    const cutoff = this.now() - FINISHED_KEEP_MS;
    const finishedAt = (item) => Date.parse(item.finishedAt || item.updatedAt) || 0;
    const byMember = new Map();
    for (const item of this.items.values()) {
      if (!isFinished(item.status)) continue;
      if (finishedAt(item) < cutoff) { this.items.delete(item.id); continue; }
      byMember.set(item.memberId, [...(byMember.get(item.memberId) || []), item]);
    }
    for (const finished of byMember.values()) {
      if (finished.length <= FINISHED_KEEP_PER_MEMBER) continue;
      finished.sort((a, b) => finishedAt(a) - finishedAt(b));
      for (const item of finished.slice(0, finished.length - FINISHED_KEEP_PER_MEMBER)) this.items.delete(item.id);
    }
  }

  /** A save soon, for changes that come in bursts (progress events). */
  saveSoon() {
    if (this.soon) return;
    this.soon = setTimeout(() => { this.soon = null; this.save().catch(() => {}); }, PROGRESS_SAVE_MS);
    this.soon.unref?.();
  }

  save() {
    if (this.soon) { clearTimeout(this.soon); this.soon = null; }
    this.prune();
    const snapshot = {
      version: 1,
      items: structuredClone([...this.items.values()]),
      members: Object.fromEntries(this.members),
      context: Object.fromEntries(this.context),
    };
    this.writing = this.writing.catch(() => {}).then(() => writePersistentJson(this.filename, snapshot));
    // Open windows mirror the queues; a change wakes them (ADR-0322).
    void this.writing.then(() => noteChange("queues"), () => {});
    return this.writing;
  }

  memberState(memberId) {
    return this.members.get(memberId) || { paused: false, pauseReason: "", updatedAt: "" };
  }

  /** Items for one member in queue order; finished items keep their place for the conversation. */
  itemsFor(memberId) {
    return [...this.items.values()].filter((item) => item.memberId === memberId);
  }

  async list(memberId = "") {
    await this.ready;
    const ids = memberId ? [memberId] : [...new Set([...this.items.values()].map((item) => item.memberId).concat([...this.members.keys()]))];
    const queues = {};
    for (const id of ids) {
      const state = this.memberState(id);
      queues[id] = { memberId: id, paused: state.paused, pauseReason: state.pauseReason, updatedAt: state.updatedAt, items: this.itemsFor(id).map(item => ({
        ...publicItem(item),
        ...(item.status === "queued" ? { pauseReason: this.pauseReasonFor(item) } : {}),
      })) };
    }
    return queues;
  }

  async get(id) {
    await this.ready;
    const item = this.items.get(idOf(id));
    if (!item) throw fail("queue item not found", 404);
    return item;
  }

  async enqueue(payload, { phoneMessage = false } = {}) {
    await this.ready;
    const memberId = idOf(payload.agentId || payload.agent?.id || payload.memberId);
    const text = String(payload.text ?? payload.prompt ?? "").trim().slice(0, MAX_TEXT);
    if (!memberId || !text) throw fail("member and follow-up text are required");
    const clientRequestId = String(payload.clientRequestId || '');
    if (clientRequestId && !/^[A-Za-z0-9_-]{1,160}$/.test(clientRequestId)) throw fail('Invalid message receipt key.');
    if (clientRequestId) {
      const existing = [...this.items.values()].find(item => item.memberId === memberId && item.clientRequestId === clientRequestId);
      if (existing) {
        if (existing.text !== text || existing.workspace !== String(payload.workspace || '') || JSON.stringify(existing.attachments) !== JSON.stringify(attachmentReferences(payload.attachments))) throw fail('This receipt belongs to a different message.', 409);
        await this.writing;
        if (!this.items.has(existing.id)) throw fail('The message could not be saved. Retry with the same receipt.', 503);
        return publicItem(existing);
      }
    }
    const workTaskId = idOf(payload.workTaskId);
    if (workTaskId) {
      // A task that was corrected or given to someone else is queued again
      // (ADR-0359); its cancelled entry stays as history.
      const existing = [...this.items.values()].find(item => item.workTaskId === workTaskId && item.status !== "cancelled");
      if (existing) return publicItem(existing);
    }
    const at = this.at();
    const item = {
      id: randomUUID(), memberId, ...(workTaskId ? { workTaskId } : {}), ...(clientRequestId ? { clientRequestId } : {}), ...(payload.typedBy === "person" ? { typedByPerson: true } : {}), workspace: String(payload.workspace || ""), text,
      attachments: attachmentReferences(payload.attachments), status: "queued",
      createdAt: at, updatedAt: at, startedAt: null, finishedAt: null, reply: "", error: "", progress: null,
      launch: privateLaunch(payload),
      // What the owner typed, for dreams (ADR-0293): from the payload's own mark, never from its fields.
      ...stampWords(payload),
      // A retry can wait (ADR-0274): it is not run, and does not hold the
      // member, until this time.
      ...(Number.isFinite(Date.parse(payload.notBefore)) ? { notBefore: new Date(payload.notBefore).toISOString() } : {}),
      ...(payload.retryOfRunId ? { retryOfRunId: String(payload.retryOfRunId).slice(0, 120), automaticRetry: payload.automaticRetry === true } : {}),
    };
    // A stop or pause after admission must still hold this item.
    if (phoneMessage) this.freshPhoneMessages.set(item, this.members.get(memberId));
    this.items.set(item.id, item);
    try { await this.save(); } catch (error) { this.items.delete(item.id); throw error; }
    return publicItem(item);
  }

  async update(id, patch) {
    const item = await this.get(id);
    if (item.status !== "queued") throw fail("Only a queued follow-up can be edited.", 409);
    if (item.workTaskId) throw fail("This follow-up is an assigned task. Delete the task to cancel it; its queued instructions cannot be edited separately.", 409);
    const text = String(patch.text ?? patch.prompt ?? "").trim().slice(0, MAX_TEXT);
    if (!text) throw fail("follow-up text is required");
    Object.assign(item, { text, updatedAt: this.at() });
    // Whoever edited it, these are not the words that were stamped.
    delete item.typed; delete item.pasted;
    await this.save();
    return publicItem(item);
  }

  /** Reorder the queued items of a member; `ids` lists the queued ids in their new order. */
  async reorder(memberId, ids) {
    await this.ready;
    const queued = this.itemsFor(memberId).filter((item) => item.status === "queued");
    const wanted = (Array.isArray(ids) ? ids : []).map(idOf);
    const known = new Set(queued.map((item) => item.id));
    if (wanted.length !== known.size || wanted.some((id) => !known.has(id)) || new Set(wanted).size !== wanted.length) throw fail("reorder must list every queued follow-up of the member exactly once");
    // Rebuild the map so iteration order (and the file) follows the request;
    // other members' items and finished items stay where they were.
    const positions = queued.map((item) => item.id);
    const byId = new Map(queued.map((item) => [item.id, item]));
    let cursor = 0;
    const rebuilt = new Map();
    for (const [id, item] of this.items) {
      if (positions.includes(id)) { const next = byId.get(wanted[cursor++]); next.updatedAt = this.at(); rebuilt.set(next.id, next); }
      else rebuilt.set(id, item);
    }
    this.items = rebuilt;
    await this.save();
    return this.itemsFor(memberId).map(publicItem);
  }

  async cancel(id) {
    const item = await this.get(id);
    if (["done", "failed", "cancelled"].includes(item.status)) return publicItem(item);
    const wasRunning = item.status === "running";
    Object.assign(item, { status: "cancelled", finishedAt: this.at(), updatedAt: this.at() });
    await this.save();
    return { ...publicItem(item), wasRunning };
  }

  async setPaused(memberId, paused, reason = "") {
    await this.ready;
    const id = idOf(memberId);
    if (!id) throw fail("member id is required");
    this.members.set(id, { paused: Boolean(paused), pauseReason: paused ? String(reason || "Paused by you.") : "", updatedAt: this.at() });
    await this.save();
    return { memberId: id, ...this.memberState(id) };
  }

  /** Cancel every queued item of a member (a fresh conversation). */
  async clear(memberId) {
    await this.ready;
    const cleared = [];
    for (const item of this.itemsFor(memberId)) if (item.status === "queued") { Object.assign(item, { status: "cancelled", finishedAt: this.at(), updatedAt: this.at() }); cleared.push(item.id); }
    if (cleared.length) await this.save();
    return cleared;
  }

  pauseReasonFor(item) {
    const state = this.memberState(item.memberId);
    if (!state.paused) return "";
    const holdsEarlierWork = state.pauseReason === RESTART_PAUSE_REASON || state.pauseReason === STOP_PAUSE_REASON;
    if (holdsEarlierWork && this.freshPhoneMessages.get(item) === state) return "";
    return state.pauseReason || "Paused by you.";
  }

  nextRunnable(memberId, now = Date.now()) {
    return this.itemsFor(memberId).find(item => item.status === "queued" &&
      !(Date.parse(item.notBefore) > now) && !this.pauseReasonFor(item)) || null;
  }

  nextQueued(memberId, now = Date.now()) {
    return this.itemsFor(memberId).find((item) => item.status === "queued" && !(Date.parse(item.notBefore) > now)) || null;
  }

  runningFor(memberId) {
    return this.itemsFor(memberId).find((item) => item.status === "running") || null;
  }

  /** Moves an item; a move the table doesn't allow, or any change to a finished item, is ignored. */
  async transition(item, patch) {
    const to = patch.status ?? item.status;
    if (isFinished(item.status) || (to !== item.status && !canMoveQueueItem(item.status, to))) return item;
    Object.assign(item, patch, { updatedAt: this.at() });
    await this.save();
    return item;
  }

  async recordContext(memberId, record) {
    await this.ready;
    const id = idOf(memberId);
    if (!id) return null;
    if (!record) this.context.delete(id); else this.context.set(id, record);
    await this.save();
    return record;
  }

  async contexts() { await this.ready; return Object.fromEntries(this.context); }
}
