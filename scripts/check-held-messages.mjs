#!/usr/bin/env node
// Messages written while Squad's local service is down (ADR-0300): held in
// this window's owned storage, in order, then posted to the member's durable
// queue with a receipt when the service is back. Pure, plus one pass against
// the real QueueStore to prove exactly once.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHeldMessages, canHold, heldNeedsReview, queueWithHeld, HELD_LIMIT, STALE_MS } from "../src/lib/held-messages.js";
import { QueueStore } from "../server/queues/store.mjs";

let disk = null;
const storage = { read: () => JSON.parse(disk || "[]"), write: (items) => { disk = JSON.stringify(items); } };
let clock = Date.parse("2026-12-01T00:00:00.000Z");
const open = () => createHeldMessages({ ...storage, now: () => clock });
const held = open();

// What may wait: a plain message. A goal, a handoff or a retry may not.
assert.equal(canHold({ prompt: "Hi" }), true);
for (const launch of [{ mode: "goal" }, { collaboration: {} }, { retryOf: "m1" }, { hop: 1 }]) assert.equal(canHold({ prompt: "Hi", ...launch }), false);

const one = held.hold("eva", { prompt: "One", workspace: "/w", model: "m", signal: {}, profile: "system prompt" });
clock += 1000;
const two = held.hold("eva", { prompt: "Two", workspace: "/w" });
const other = held.hold("noah", { prompt: "Other", workspace: "/w" });
assert.deepEqual(held.forMember("eva").map((item) => item.text), ["One", "Two"], "in the order written");
assert.match(one.id, /^[A-Za-z0-9_-]{1,160}$/, "the id is the queue's receipt key");
assert.ok(!/signal|system prompt/.test(disk), "only what resending needs is kept");
assert.deepEqual(open().all().map((item) => item.id), [one.id, two.id, other.id], "a reload keeps them");

// Shown in the member's own follow-up list, after what the bridge holds.
const view = queueWithHeld({ paused: false, items: [{ id: "q1", status: "queued", text: "On the bridge" }] }, held.forMember("eva"), { now: clock });
assert.deepEqual(view.items.map((item) => item.text), ["On the bridge", "One", "Two"]);
assert.ok(view.items[1].held && view.items[1].status === "queued");
const same = { paused: true, items: [] };
assert.equal(queueWithHeld(same, []), same, "nothing held changes nothing");
assert.equal(queueWithHeld(undefined, held.forMember("noah")).items.length, 1, "with no queue yet, it still shows");

held.edit(two.id, "Two, edited");
held.remove(other.id);
assert.deepEqual(held.all().map((item) => item.text), ["One", "Two, edited"]);

// Delivery: in order, stops at the first unreachable, never repeats.
const directory = await mkdtemp(join(tmpdir(), "squad-held-"));
try {
  const queue = new QueueStore({ squadStateDir: directory });
  await queue.ready;
  let lose = true;
  const deliver = async (item) => {
    const saved = await queue.enqueue({ agentId: item.agentId, text: item.text, workspace: item.workspace, clientRequestId: item.id });
    // The bridge took it, and its answer was lost.
    if (lose) { lose = false; throw Object.assign(new Error("did not answer"), { code: "bridge-unreachable" }); }
    return saved;
  };
  await held.flush(deliver, { hasMember: () => true });
  assert.equal(held.all().length, 2, "an answer that was lost keeps the message and everything behind it");
  await Promise.all([held.flush(deliver, { hasMember: () => true }), held.flush(deliver, { hasMember: () => true })]);
  assert.equal(held.all().length, 0);
  assert.deepEqual(queue.itemsFor("eva").map((item) => item.text), ["One", "Two, edited"], "each ran into the queue once, in order");
} finally { await rm(directory, { recursive: true, force: true }); }

// Old words ask first, and hold what waits behind them; other members go.
const old = held.hold("eva", { prompt: "Ship it tonight", workspace: "/w" });
clock += STALE_MS + 1;
held.hold("eva", { prompt: "And then tell me", workspace: "/w" });
held.hold("noah", { prompt: "Fresh", workspace: "/w" });
assert.equal(heldNeedsReview(old, clock), true);
const sent = [];
const record = async (item) => { sent.push(item.text); };
await held.flush(record, { hasMember: () => true });
assert.deepEqual(sent, ["Fresh"], "a message over a day old waits for the person");
held.approve("eva");
await held.flush(record, { hasMember: () => true });
assert.deepEqual(sent, ["Fresh", "Ship it tonight", "And then tell me"]);

// A member who is gone never hands their message to someone else.
const gone = held.hold("ana", { prompt: "Hello", workspace: "/w" });
await held.flush(record, { hasMember: () => false });
assert.ok(!sent.includes("Hello"));
assert.match(held.all().find((item) => item.id === gone.id).error, /no longer in this Squad/);
held.remove(gone.id);

// A refusal is shown and waits; it is not tried again by itself.
held.hold("eva", { prompt: "Refused", workspace: "/w" });
let tries = 0;
const refuse = async () => { tries++; throw new Error("Choose a workspace."); };
await held.flush(refuse, { hasMember: () => true });
await held.flush(refuse, { hasMember: () => true });
assert.equal(tries, 1);
assert.equal(held.all()[0].error, "Choose a workspace.");
held.approve("eva");
await held.flush(refuse, { hasMember: () => true });
assert.equal(tries, 2, "Send tries again");
held.remove(held.all()[0].id);

for (let index = 0; index < HELD_LIMIT; index++) held.hold("eva", { prompt: `n${index}` });
assert.equal(held.hold("eva", { prompt: "one too many" }), null, "a full list refuses instead of dropping the oldest");

console.log("check-held-messages: ok (plain messages only, saved in order across a reload, shown with the member's queue, edited and removed, delivered once each even when the answer is lost, old ones ask first, refusals and missing members wait)");
