#!/usr/bin/env node
// One run-status vocabulary (ADR-0296): src/lib/run-status.js is the list
// and the transition function every JS reader uses, and the Rust daemon's
// LIVE_RUN_STATUSES must match it. Pure: no bridge, no cargo.
//
// Proves: the moves as a table (finished is final, so a stopped turn is
// never rewritten by a late result); the Rust list equals the JS list; no
// JS module keeps its own copy of the live list.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { FINISHED_RUN_STATUSES, LIVE_RUN_STATUSES, RUN_STATUSES, isLiveRunStatus, nextRunStatus } from "../src/lib/run-status.js";

const root = new URL("..", import.meta.url);

// 1. The vocabulary and its moves.
assert.deepEqual(LIVE_RUN_STATUSES, ["queued", "launching", "running"]);
assert.deepEqual(FINISHED_RUN_STATUSES, ["completed", "failed", "stopped", "interrupted"]);
assert.deepEqual(RUN_STATUSES, [...LIVE_RUN_STATUSES, ...FINISHED_RUN_STATUSES]);
for (const from of RUN_STATUSES) for (const to of RUN_STATUSES) {
  const expected = LIVE_RUN_STATUSES.includes(from) ? to : null;
  assert.equal(nextRunStatus(from, to), expected, `${from} -> ${to}`);
}
assert.equal(nextRunStatus("stopped", "completed"), null, "a late result never rewrites a stopped turn (it was rewritten to completed before)");
assert.equal(nextRunStatus("stopped", "failed"), null);
assert.equal(nextRunStatus(undefined, "running"), "running", "a new run takes its first status");
assert.equal(nextRunStatus("running", "rejected"), null, "a status outside the list is refused");
assert.equal(isLiveRunStatus("launching"), true);
assert.equal(isLiveRunStatus("LAUNCHING"), true, "case-insensitive, as presence reads it");
assert.equal(isLiveRunStatus("completed"), false);

// 2. The Rust daemon agrees.
const daemon = await readFile(new URL("daemon/src/daemon.rs", root), "utf8");
const rust = daemon.match(/pub const LIVE_RUN_STATUSES: \[&str; \d+\] = \[([^\]]*)\];/);
assert.ok(rust, "daemon/src/daemon.rs declares pub const LIVE_RUN_STATUSES");
assert.deepEqual([...rust[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]), LIVE_RUN_STATUSES, "the daemon's live list is the bridge's");
for (const file of ["daemon/src/daemon.rs", "daemon/src/analytics.rs"]) {
  const source = await readFile(new URL(file, root), "utf8");
  assert.doesNotMatch(source.replace(rust[0], ""), /"queued" \| "running"|run\.status == "queued" \|\| run\.status == "running"/, `${file} reads LIVE_RUN_STATUSES instead of its own list`);
}

// 3. No JS copy of the live list is left.
const tracked = execFileSync("git", ["ls-files", "server.mjs", "server", "src/lib", "src/App.jsx"], { cwd: root, encoding: "utf8" }).split("\n").filter((file) => /\.(m?js|jsx)$/.test(file) && file !== "src/lib/run-status.js");
const copies = [];
for (const file of tracked) {
  const source = await readFile(new URL(file, root), "utf8");
  // A copy is an array of run statuses only that names all three live ones
  // (task, job and queue-item lists mix in their own states and are not runs).
  for (const match of source.matchAll(/\[((?:\s*["'][a-z-]+["']\s*,?)+)\]/g)) {
    const items = [...match[1].matchAll(/["']([a-z-]+)["']/g)].map((item) => item[1]);
    if (items.every((item) => RUN_STATUSES.includes(item) || item === "starting") && LIVE_RUN_STATUSES.every((item) => items.includes(item))) {
      copies.push(`${file}: ${source.slice(0, match.index).split("\n").length}: ${match[0]}`);
    }
  }
}
assert.deepEqual(copies, [], "run-status lists live in src/lib/run-status.js only");

console.log("check-run-status: ok (one vocabulary, finished is final, a stopped turn stays stopped, the daemon's live list matches, no JS copies)");
