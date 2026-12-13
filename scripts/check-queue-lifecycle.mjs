#!/usr/bin/env node
// A member queue item's lifecycle (ADR-0295): queued -> running ->
// done | failed | cancelled, with terminal states final. Pure: a real
// QueueStore in a temp dir and a fake turn, no bridge.
//
// Proves: a cancelled item is reported as stopped, not "could not reply";
// a finished item never moves again; progress events don't rewrite the file
// on every event; finished items are pruned by age and count.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { QueueStore, QUEUE_STATUSES, canMoveQueueItem } from "../server/queues/store.mjs";
import { QueueDispatcher } from "../server/queues/dispatcher.mjs";
import { settingKeyFor } from "../server/notify/policy.mjs";

const DAY = 24 * 60 * 60 * 1000;
const directory = await mkdtemp(join(tmpdir(), "squad-queue-lifecycle-"));
async function waitFor(check, description) {
  const deadline = Date.now() + 5000;
  while (!check()) {
    assert.ok(Date.now() < deadline, `Timed out waiting for ${description}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
try {
  // 1. The allowed moves, as a table.
  assert.deepEqual(QUEUE_STATUSES, ["queued", "running", "done", "failed", "cancelled"]);
  const allowed = { queued: ["running", "failed", "cancelled"], running: ["done", "failed", "cancelled"], done: [], failed: [], cancelled: [] };
  for (const from of QUEUE_STATUSES) for (const to of QUEUE_STATUSES) {
    assert.equal(canMoveQueueItem(from, to), allowed[from].includes(to), `${from} -> ${to}`);
  }
  let clock = Date.parse("2026-11-30T00:00:00.000Z");
  const store = new QueueStore({ squadStateDir: directory, now: () => clock });
  await store.ready;
  const item = await store.get((await store.enqueue({ agentId: "eva", text: "One" })).id);
  await store.transition(item, { status: "cancelled", finishedAt: store.at() });
  await store.transition(item, { status: "done", reply: "late" });
  assert.equal(item.status, "cancelled", "a finished item never moves again");
  assert.equal(item.reply, "", "and a late result is not written onto it");

  // 2. A cancelled running item is reported as stopped.
  const events = [];
  let release;
  const dispatcher = new QueueDispatcher({
    store, isMemberBusy: async () => false, emit: (name, data) => events.push([name, data]), now: () => clock,
    executeTurn: (payload, { signal, onEvent }) => new Promise((resolve, reject) => {
      release = resolve;
      for (let index = 0; index < 50; index++) onEvent("progress", { items: [{ id: `step-${index}` }], summary: `step ${index}` });
      signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    }),
  });
  let writes = 0;
  const save = store.save.bind(store);
  store.save = () => { writes++; return save(); };
  const running = await store.get((await store.enqueue({ agentId: "noah", text: "Long one" })).id);
  dispatcher.schedule();
  await waitFor(() => release && running.progress?.summary === "step 49", "the running turn and all progress events");
  assert.equal(running.status, "running");
  assert.ok(writes <= 3, `50 progress events must not rewrite queues.json 50 times (wrote ${writes})`);
  await dispatcher.cancelItem(running.id);
  const finishedFor = id => events.some(([name, data]) => name === "chat.finished" && data.queueItemId === id);
  await waitFor(() => finishedFor(running.id), "cancellation to be published");
  const finished = events.find(([name, data]) => name === "chat.finished" && data.queueItemId === running.id)?.[1];
  assert.equal(finished?.status, "stopped", "a cancelled item is a stopped chat, not a failed one");
  assert.equal(settingKeyFor({ name: "chat.finished", ...finished }), null, "and no \"could not reply\" notification");
  assert.equal(running.progress?.summary, "step 49", "the last progress is kept");
  const saved = JSON.parse(await readFile(join(directory, "queues.json"), "utf8"));
  assert.equal(saved.items.find((entry) => entry.id === running.id)?.status, "cancelled");

  // 3. A done item is still a completed chat.
  await store.setPaused("noah", false);
  const next = await store.get((await store.enqueue({ agentId: "noah", text: "Short" })).id);
  release = undefined;
  dispatcher.schedule();
  await waitFor(() => release, "the second turn to start");
  release({ reply: "Done." });
  // The in-memory status changes before the durable save. Only the
  // notification proves that the dispatcher has finished the transition.
  await waitFor(() => finishedFor(next.id), "completion to be published");
  assert.equal(next.status, "done");
  assert.equal(events.filter(([name, data]) => name === "chat.finished" && data.queueItemId === next.id).at(-1)?.[1].status, "completed");
  dispatcher.close();

  // 4. Finished items are pruned: older than 30 days, or past 200 per member.
  for (let index = 0; index < 205; index++) {
    clock += 1000;
    const entry = await store.get((await store.enqueue({ agentId: "ana", text: `n${index}` })).id);
    await store.transition(entry, { status: "running" });
    await store.transition(entry, { status: "done", finishedAt: store.at() });
  }
  const waiting = await store.enqueue({ agentId: "ana", text: "still waiting" });
  const ana = store.itemsFor("ana");
  assert.equal(ana.filter((entry) => entry.status === "done").length, 200, "at most 200 finished items per member");
  assert.ok(ana.some((entry) => entry.id === waiting.id), "a queued item is never pruned");
  assert.equal(ana.find((entry) => entry.status === "done").text, "n5", "the oldest finished go first");
  clock += 31 * DAY;
  await store.enqueue({ agentId: "ana", text: "a month later" });
  assert.equal(store.itemsFor("ana").filter((entry) => entry.status === "done").length, 0, "finished items older than 30 days are pruned");
  assert.ok(store.itemsFor("ana").some((entry) => entry.id === waiting.id), "however old, queued work stays");

  // 5. A restart (ADR-0300). A follow-up that never started runs when the
  // computer is back; one interrupted mid-turn still waits for a person, and
  // so does one that has waited more than a day.
  const restartDir = await mkdtemp(join(tmpdir(), "squad-queue-restart-"));
  try {
    let at = Date.parse("2026-12-01T00:00:00.000Z");
    const open = () => new QueueStore({ squadStateDir: restartDir, now: () => at });
    const before = open();
    await before.ready;
    const fresh = await before.enqueue({ agentId: "eva", text: "accepted just before the restart", clientRequestId: "mobile_phone_1", typedBy: "person" });
    const half = await before.get((await before.enqueue({ agentId: "noah", text: "half done" })).id);
    await before.transition(half, { status: "running" });
    await before.enqueue({ agentId: "noah", text: "behind it" });
    await before.enqueue({ agentId: "kai", text: "paused by a person" });
    await before.setPaused("kai", true, "Paused by you.");
    // Only what the person typed runs by itself (ADR-0300).
    await before.enqueue({ agentId: "lia", text: "from an automation" });
    await before.enqueue({ agentId: "ida", text: "an assigned task", workTaskId: "t1", typedBy: "person" });
    await before.enqueue({ agentId: "bo", text: "typed", typedBy: "person" });
    await before.enqueue({ agentId: "bo", text: "from another member" });
    await before.enqueue({ agentId: "gus", text: "typed behind a failure", typedBy: "person" });
    await before.setPaused("gus", true, "The previous follow-up failed: no reply");
    // An edit keeps the person's mark: the edited words are still theirs. The
    // mark is its own field, `typedByPerson`, apart from Dreaming's `typed`.
    const edited = await before.enqueue({ agentId: "ed", text: "typed, then edited", typedBy: "person" });
    await before.update(edited.id, { text: "typed, then edited again" });
    const savedEdit = JSON.parse(await readFile(join(restartDir, "queues.json"), "utf8")).items.find((item) => item.id === edited.id);
    assert.deepEqual([savedEdit.typedByPerson, savedEdit.typed], [true, undefined], "the restart rule's mark is typedByPerson and survives an edit");
    at += 60_000;
    const after = open();
    await after.ready;
    assert.equal(after.memberState("eva").paused, false, "a follow-up that never started does not pause its member after a restart");
    assert.equal(after.memberState("noah").paused, true, "an interrupted turn still waits for a person");
    assert.equal(after.memberState("kai").pauseReason, "Paused by you.", "a person's pause stays theirs");
    for (const id of ["lia", "ida", "bo"]) assert.equal(after.memberState(id).paused, true, `${id}: work the person did not type still waits for them after a restart`);
    assert.match(after.memberState("gus").pauseReason, /failed/, "a member paused by a failure stays paused");
    const ran = [], completed = [];
    const resumed = new QueueDispatcher({ store: after, emit: (name, data) => {
      if (name === "chat.finished") completed.push(data);
    }, isMemberBusy: async () => false, now: () => at, executeTurn: async (payload) => { ran.push(payload.prompt); return { reply: "ok" }; } });
    resumed.schedule();
    await waitFor(() => completed.length >= 2, "both resumed turns to finish");
    assert.equal(after.memberState("ed").paused, false, "an edited follow-up the person typed still runs by itself");
    assert.deepEqual(ran.sort(), ["accepted just before the restart", "typed, then edited again"], "it runs once, and nothing paused runs");
    assert.equal((await after.enqueue({ agentId: "eva", text: "accepted just before the restart", clientRequestId: "mobile_phone_1" })).id, fresh.id, "the phone's retry finds it");
    await resumed.tick();
    assert.equal(after.nextRunnable("eva"), null, "the retry left no pending turn");
    assert.equal(ran.length, 2, "and does not run it again");
    resumed.close();
    await after.enqueue({ agentId: "ana", text: "a day old", clientRequestId: "mobile_phone_2", typedBy: "person" });
    at += DAY + 1;
    const later = open();
    await later.ready;
    assert.equal(later.memberState("ana").paused, true, "a follow-up that waited over a day asks before it runs");
    assert.match(later.memberState("ana").pauseReason, /waited more than a day/);
  } finally { await rm(restartDir, { recursive: true, force: true }); }

  console.log("check-queue-lifecycle: ok (a restart runs what never started, allowed moves as a table, terminal states final, a cancelled item reports stopped with no failure notification, progress coalesced, finished items pruned by age and count)");
} finally { await rm(directory, { recursive: true, force: true }); }
