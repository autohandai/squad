#!/usr/bin/env node
// What the ownership boot does with each event once Squad is open (ADR-0297).
// Pure: the decision table OwnershipBootstrap.jsx follows.
//
// Proves: a failed poll or a dropped event stream keeps the app mounted
// (ADR-0123: a passing outage shows one quiet line and recovers without a
// reload); only an answer that changes the generation, storage key or state,
// a malformed event or an explicit invalidation leaves.
import assert from "node:assert/strict";
import { ownershipStep } from "../src/lib/ownership-boot.js";

const ready = { state: "ready", generation: "g1", storageKey: "personal:me" };

// Before anything is mounted.
assert.equal(ownershipStep(null, { type: "answer", next: ready }), "apply");
assert.equal(ownershipStep(null, { type: "failure" }), "show-error", "before the app opens a failure is shown, with Retry");
assert.equal(ownershipStep(null, { type: "stream-error" }), "poll", "a dropped stream before mount just asks again");
assert.equal(ownershipStep(null, { type: "invalidated" }), "ignore");

// Mounted: passing outages keep the app.
assert.equal(ownershipStep(ready, { type: "failure" }), "stay", "one failed /api/ownership/context poll keeps the app mounted (it reloaded to /squad before)");
assert.equal(ownershipStep(ready, { type: "stream-error" }), "stay", "a dropped event stream keeps it too");
assert.equal(ownershipStep(ready, { type: "answer", next: { ...ready } }), "apply", "the same answer after an outage carries on where it was");

// Mounted: a real change leaves.
assert.equal(ownershipStep(ready, { type: "answer", next: { ...ready, generation: "g2" } }), "leave");
assert.equal(ownershipStep(ready, { type: "answer", next: { ...ready, storageKey: "team:acme" } }), "leave");
assert.equal(ownershipStep(ready, { type: "answer", next: { ...ready, state: "changing" } }), "leave");
assert.equal(ownershipStep(ready, { type: "malformed" }), "leave", "an event Squad can't read is not trusted");
assert.equal(ownershipStep(ready, { type: "invalidated" }), "leave");

// Once leaving, every answer continues the leave.
assert.equal(ownershipStep(ready, { type: "answer", next: ready }, { leaving: true }), "leave");
assert.equal(ownershipStep(ready, { type: "failure" }, { leaving: true }), "stay", "a failure while leaving waits for the next answer");

console.log("check-ownership-boot: ok (a failed poll or dropped stream keeps Squad open; only a changed answer, a malformed event or an invalidation leaves)");
