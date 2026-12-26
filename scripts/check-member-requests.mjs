#!/usr/bin/env node
// ADR-0357: a change a member asked to make waits for the person instead of
// being dropped after fifteen seconds, and only the person's answer applies it.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSquadManagement } from "../server/team/member-management.mjs";
import { createMemberRequests } from "../server/team/member-requests.mjs";
import { decisionRows, workAttentionCount } from "../src/lib/work-attention.js";

const stateDir = await mkdtemp(join(tmpdir(), "squad-member-requests-"));
let now = Date.parse("2026-12-26T00:00:00Z");
let answer;               // what the live question returns; undefined: nobody answered
let asked = 0;
const sent = [], events = [];
const members = {
  dev: { agent: { id: "dev", name: "Jen", permissions: { permissionMode: "interactive" }, workspace: "", projects: [] } },
  mara: { agent: { id: "mara", name: "Mara", permissions: {} } },
};
let requests;
const open = () => createMemberRequests({
  stateDir, clock: () => now, emit: (type) => events.push(type),
  members: async () => Object.values(members).map((row) => row.agent),
  apply: ({ memberId, workspace, toolName, args, beyond }) => manage(toolName, args, { memberId, runId: "", workspace }, () => {}, { allowed: { beyond } }),
});
const manage = createSquadManagement({
  actions: () => ({ memberAccess: async (id) => members[id] }),
  askPerson: async () => { asked++; if (answer === "unwatched") throw Object.assign(Error("nobody is watching"), { status: 409 }); return answer === undefined ? { status: "timeout" } : { status: "answered", answer }; },
  keepRequest: (input) => requests.add(input),
  request: async (path, method = "GET", value) => { if (method !== "GET") sent.push({ path, method, value }); return path.includes("/members/") ? { id: "mara", revision: 3 } : { ok: true }; },
});
const session = { memberId: "dev", runId: "run-1", workspace: "" };
const call = (tool, args) => manage(tool, args, session, () => {});
const room = { name: "Launch room", member_ids: ["mara", "dev"], request_id: "one" };

try {
  requests = open();
  // Unanswered, or nobody watching: kept, not dropped, and nothing applied.
  const first = await call("squad_create_group_chat", room);
  assert.equal(first.status, "waiting_for_person");
  answer = "unwatched";
  const again = await call("squad_create_group_chat", { ...room, request_id: "two" });
  assert.equal(again.request_id, first.request_id, "the same change asked again is the same row");
  assert.equal(sent.length, 0, "nothing is applied while it waits");
  const [row] = await requests.list();
  assert.equal(row.summary, "Create group chat: Launch room");
  assert.equal(workAttentionCount({ memberRequests: [row] }), 1, "it counts as waiting for the person");
  assert.equal(decisionRows({ memberRequests: [row] })[0].kind, "change");

  // A restart keeps it, and two windows cannot apply it twice.
  requests = open();
  const [one, two] = await Promise.allSettled([requests.decide(row.id, "allow"), requests.decide(row.id, "allow")]);
  assert.equal(one.value.status, "allowed"); assert.equal(two.reason.status, 410);
  assert.equal(sent.length, 1, "applied exactly once"); assert.equal(sent[0].value.name ?? sent[0].value.title, "Launch room");
  assert.equal((await requests.list()).length, 0);
  assert.equal((await requests.list({ memberId: "dev", all: true }))[0].status, "allowed", "the member can see the answer");
  assert.ok(events.includes("member.requests.changed"));

  // A no is still a no: live, and in Inbox.
  answer = "Deny";
  await assert.rejects(call("squad_create_group_chat", { ...room, name: "Other" }), /denied/);
  assert.equal((await requests.list()).length, 0, "a live Deny is not queued");
  answer = undefined;
  const denied = await call("squad_create_group_chat", { ...room, name: "Other" });
  assert.equal((await requests.decide(denied.request_id, "deny")).status, "denied");
  assert.equal(sent.length, 1);
  await assert.rejects(requests.decide(denied.request_id, "allow"), (error) => error.status === 410, "a denied request cannot be allowed later");

  // Looking something up is not worth a row a week later.
  await assert.rejects(call("squad_list_routines", {}).then((value) => { if (value.status) throw Error("queued"); throw Error("did not answer in time"); }), /did not answer in time/);
  assert.equal((await requests.list()).length, 0, "read-only tools are not queued");

  // What was asked for is what is allowed: a wider grant needs a new question.
  const grant = await call("squad_set_member_permissions", { member_id: "mara", connectors: true, manage_team: true });
  const wide = (await requests.list())[0];
  assert.match(wide.summary, /^Set member permissions: Mara \(grants .*connectors/);
  const before = asked;
  // A block saved meanwhile wins over the Allow, and the row says why.
  members.dev.agent.permissions = { permissionMode: "interactive", builtInPolicies: { squad_set_member_permissions: "block" } };
  await assert.rejects(requests.decide(grant.request_id, "allow"), /blocked/);
  assert.equal(asked, before, "allowing never asks a second time");
  assert.equal(sent.length, 1, "nothing applied");
  assert.match((await requests.list({ all: true })).find((item) => item.id === grant.request_id).result, /blocked/);
  members.dev.agent.permissions = { permissionMode: "interactive" };
  await assert.rejects(manage("squad_set_member_permissions", { member_id: "mara", connectors: true }, session, () => {}, { allowed: { beyond: "" } }), /would now grant connectors/);
  const removed = await call("squad_create_group_chat", { ...room, name: "Gone" });
  members.dev.removed = true;
  await assert.rejects(requests.decide(removed.request_id, "allow"), /no longer available/);
  members.dev.removed = false;

  // Bounded: ten each, seven days, and a decided row keeps no arguments.
  for (let index = 0; index < 10; index++) await call("squad_create_group_chat", { ...room, name: `Room ${index}` });
  await assert.rejects(call("squad_create_group_chat", { ...room, name: "One more" }), /already wait/);
  now += 7 * 24 * 60 * 60_000;
  assert.equal((await requests.list()).length, 0, "they expire after a week");
  const saved = JSON.parse(await readFile(join(stateDir, "member-requests.json"), "utf8"));
  assert.ok(saved.items.every((item) => item.status !== "pending" && !Object.keys(item.args).length));
  console.log("Member requests: kept when unanswered, applied once on Allow, refused on Deny, block, removal or a wider grant.");
} finally { await rm(stateDir, { recursive: true, force: true }); }
