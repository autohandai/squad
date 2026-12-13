// Messages written while Squad's local service does not answer (ADR-0300).
//
// A front for the member queue, not a second queue: an item waits here only
// until the service is back, is then posted to `/api/queues/:member/items`
// with its id as the receipt key (`clientRequestId`), and leaves. The bridge
// answers a repeat with the item it already has, so a lost answer or a second
// window never sends a message twice. Pure: storage, clock and delivery are
// passed in (scripts/check-held-messages.mjs).

/** A message older than this asks before it is sent. */
export const STALE_MS = 24 * 60 * 60 * 1000;
export const HELD_LIMIT = 100;

/** Only a plain message may wait: a goal, handoff or retry depends on what is live now. */
export function canHold(launch = {}) {
  return launch.mode !== "goal" && !launch.collaboration && !launch.retryOf && !launch.hop;
}

export function heldNeedsReview(item, now = Date.now()) {
  return Boolean(item.error) || (!item.approvedAt && !(now - Date.parse(item.createdAt) <= STALE_MS));
}

/** The member's queue as the follow-up list shows it, with what waits here last. */
export function queueWithHeld(queue, held, { now = Date.now() } = {}) {
  if (!held?.length) return queue;
  return { paused: false, pauseReason: "", ...queue, held: held.length, heldReview: held.some((item) => heldNeedsReview(item, now)), items: [...(queue?.items || []), ...held.map((item) => ({ ...item, status: "queued", held: true }))] };
}

export function createHeldMessages({ read, write, now = Date.now, newId = () => `held-${crypto.randomUUID()}`, changed = () => {} }) {
  let flushing = null;
  // Re-read before every change: another window may have changed the list.
  const load = () => { const items = read(); return Array.isArray(items) ? items.filter((item) => item?.id && item.agentId && item.text) : []; };
  const store = (items) => { write(items); changed(items); };
  const change = (fn) => store(fn(load()));
  const patch = (id, fields) => change((items) => items.map((item) => (item.id === id ? { ...item, ...fields } : item)));
  return {
    all: load,
    forMember: (agentId) => load().filter((item) => item.agentId === agentId),
    /** Saves a message to send later; null when the list is full or it could not be saved. */
    hold(agentId, launch) {
      const items = load();
      if (items.length >= HELD_LIMIT) return null;
      const item = { id: newId(), agentId, text: String(launch.prompt || "").trim(), createdAt: new Date(now()).toISOString(),
        workspace: launch.workspace || "", policy: launch.policy, model: launch.model, effort: launch.effort || "", access: launch.access || "",
        attachments: launch.attachments || [] };
      store([...items, item]);
      // A write the window's storage refused is not a saved message.
      return load().some((entry) => entry.id === item.id) ? item : null;
    },
    edit(id, text) { if (String(text || "").trim()) patch(id, { text: String(text).trim(), error: "" }); },
    remove(id) { change((items) => items.filter((item) => item.id !== id)); },
    /** The person read a member's waiting messages and said to send them. */
    approve(agentId) { const approvedAt = new Date(now()).toISOString(); change((items) => items.map((item) => (item.agentId === agentId ? { ...item, approvedAt, error: "" } : item))); },
    /** Posts what may go, oldest first, one at a time. A member's order is kept: one that waits holds those behind it. */
    flush(deliver, { hasMember }) {
      if (flushing) return flushing;
      flushing = (async () => {
        const waiting = new Set();
        for (const { id } of load()) {
          const item = load().find((entry) => entry.id === id);
          if (!item || waiting.has(item.agentId)) continue;
          if (heldNeedsReview(item, now())) { waiting.add(item.agentId); continue; }
          if (!hasMember(item.agentId)) { patch(id, { error: "This member is no longer in this Squad." }); waiting.add(item.agentId); continue; }
          try { await deliver(item); } catch (error) {
            if (error?.code === "bridge-unreachable" || error?.name === "AbortError") return;
            patch(id, { error: String(error?.message || error) });
            waiting.add(item.agentId);
            continue;
          }
          change((items) => items.filter((entry) => entry.id !== id));
        }
      })().finally(() => { flushing = null; });
      return flushing;
    },
  };
}
