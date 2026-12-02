#!/usr/bin/env node
// ADR-0317: a leader's Manage the team covers group chats, channels and
// routines; members' permissions can be set over MCP, never above the acting
// member's own; a message that names a member answers with that member only;
// group chats hold thirty members.
import assert from "node:assert/strict";
import { namedMemberIds, resolveMentions, resolveResponderRecipients } from "../src/lib/channel-responders.js";
import { resolveChannelMentionTargets } from "../src/lib/channel-mentions.js";
import { GROUP_CHAT_MAX_MEMBERS } from "../src/lib/group-chats.js";
import { MANAGE_TEAM_CORE_TOOLS, managesTeam, memberLevel, teamToolPolicy, withConnectors, withTeamManagement } from "../src/lib/permission-policy.js";
import { mergeMemberProfile, withLaunchForLevel } from "../src/lib/member-shaping.js";
import { MANAGEMENT_TOOLS } from "../server/control-plane/management.mjs";
import { createSquadManagement, grantsBeyond } from "../server/team/member-management.mjs";

// --- Manage the team, including leaders switched on before ADR-0317 --------
// Chief of Staff's saved rules from before: the nine core tools allowed, the
// group chat tool still at its default ask. The screenshot's refusal.
const legacyLeader = { permissionMode: "unrestricted", builtInPolicies: { ...Object.fromEntries(MANAGE_TEAM_CORE_TOOLS.map((tool) => [tool, "allow"])), squad_create_group_chat: "ask", squad_create_channel: "ask" } };
assert.equal(managesTeam(legacyLeader), true, "a leader switched on before keeps the switch on");
for (const tool of ["squad_create_group_chat", "squad_create_channel", "squad_create_routine", "squad_set_member_permissions"]) {
  assert.equal(teamToolPolicy(legacyLeader, tool), "allow", `Manage the team covers ${tool}`);
}
assert.equal(teamToolPolicy({ ...legacyLeader, builtInPolicies: { ...legacyLeader.builtInPolicies, squad_create_group_chat: "block" } }, "squad_create_group_chat"), "block", "a saved block still wins");
assert.equal(teamToolPolicy({}, "squad_create_group_chat"), "ask", "without the switch a member asks");
assert.equal(teamToolPolicy(legacyLeader, "squad_post_channel"), "allow", "tools outside the team keep their own rule");
const switchedOn = withTeamManagement({}, true);
assert.equal(switchedOn.builtInPolicies.squad_create_group_chat, "allow", "the switch now writes the group chat tool too");
assert.equal(managesTeam(withTeamManagement(switchedOn, false)), false);

// --- Granting no more than the acting member has --------------------------
const askFirst = { permissionMode: "interactive" };
assert.equal(memberLevel({}).id, "ask_first", "unknown reads as Ask me first, as the menu does");
assert.equal(grantsBeyond(legacyLeader, { level: "act_on_its_own", manage_team: true }), "", "a leader can hand on what it has");
assert.equal(grantsBeyond(legacyLeader, { connectors: true }), "connectors");
assert.equal(grantsBeyond(askFirst, { level: "act_on_its_own" }), "“Act on its own”");
assert.equal(grantsBeyond(askFirst, { level: "play_it_safe", manage_team: false, connectors: false }), "", "taking away is never beyond");
assert.equal(grantsBeyond(withConnectors(askFirst, true), { connectors: true }), "");

// --- A level set over MCP is the level runs launch with -------------------
// Runs read launch.policy, which is not a revisioned field. A member set to
// Play it safe by a leader must not keep launching with "yes".
{
  const local = { id: "mara", profileRevision: 3, permissions: { permissionMode: "unrestricted" }, launch: { mode: "prompt", policy: "yes", model: "m" } };
  const saved = { id: "mara", profileRevision: 4, permissions: { permissionMode: "restricted" } };
  assert.deepEqual(mergeMemberProfile(local, saved).launch, { mode: "prompt", policy: "restricted", model: "m" }, "the desktop's copy launches as the new level");
  assert.equal(withLaunchForLevel({ permissions: { permissionMode: "interactive" }, launch: { policy: "yes" } }, { permissions: { permissionMode: "unrestricted" } }).launch.policy, "ask");
  const unchanged = { permissions: { permissionMode: "unrestricted" }, launch: { policy: "restricted" } };
  assert.equal(withLaunchForLevel(unchanged, unchanged), unchanged, "an edit that leaves the level alone leaves a hand-set policy alone");
  const external = { permissions: { permissionMode: "external" }, launch: { policy: "yes" } };
  assert.equal(withLaunchForLevel(external, {}), external, "modes outside the menu are left as they are");
}

// --- The managed adapter, with a stand-in bridge --------------------------
function harness(actorPermissions, { answer } = {}) {
  const asked = [];
  const requests = [];
  const members = { lead: { agent: { id: "lead", name: "Chief of Staff", permissions: actorPermissions, workspace: "/w", projects: [] } }, mara: { agent: { id: "mara", name: "Mara", permissions: {} } } };
  const manage = createSquadManagement({
    actions: () => ({ memberAccess: async (id) => members[id] }),
    request: async (path, method = "GET", value) => {
      requests.push({ path, method, value });
      if (path.startsWith("/api/control-plane/members/") && method === "GET") return { id: "mara", revision: 3 };
      return { ok: true, path, method, value };
    },
    askPerson: async (question) => { asked.push(question); return answer === undefined ? { status: "timeout" } : { status: "answered", answer }; },
  });
  const session = { memberId: "lead", runId: "run-1", workspace: "/w" };
  return { asked, requests, call: (tool, input) => manage(tool, input, session, () => {}) };
}

{
  const lead = harness(legacyLeader);
  await lead.call("squad_create_group_chat", { name: "Autohand Writing Room", member_ids: ["mara", "lead"], request_id: "writers-room-2026" });
  assert.equal(lead.asked.length, 0, "a leader creates a group chat without asking (the screenshot's bug)");
  assert.ok(lead.requests.some((entry) => entry.path.startsWith("/api/group-chats") && entry.method === "POST"));
}
{
  const lead = harness(legacyLeader);
  await lead.call("squad_set_member_permissions", { member_id: "mara", level: "play_it_safe", manage_team: false });
  assert.equal(lead.asked.length, 0, "a leader sets a member's permissions over MCP without asking");
  const patch = lead.requests.find((entry) => entry.method === "PATCH");
  assert.deepEqual(patch.value, { permissions: { level: "play_it_safe", manage_team: false }, expectedRevision: 3 });
}
{
  const lead = harness(legacyLeader);
  await assert.rejects(lead.call("squad_set_member_permissions", { member_id: "mara", connectors: true }), /did not answer in time/, "a grant beyond its own goes to the person");
  assert.match(lead.asked[0].question, /grants connectors, more than Chief of Staff has/);
  const approved = harness(legacyLeader, { answer: "Allow once" });
  await approved.call("squad_set_member_permissions", { member_id: "mara", connectors: true });
  assert.ok(approved.requests.some((entry) => entry.method === "PATCH"), "the person's Allow once lets it through");
  const denied = harness(legacyLeader, { answer: "Deny" });
  await assert.rejects(denied.call("squad_set_member_permissions", { member_id: "mara", connectors: true }), /denied/);
}
{
  const member = harness({ permissionMode: "interactive" });
  await assert.rejects(member.call("squad_create_group_chat", { name: "Room", member_ids: ["mara", "lead"] }), /did not answer in time/, "without Manage the team a member still asks");
  assert.equal(member.asked.length, 1);
}

// --- Thirty members to a group chat ----------------------------------------
assert.equal(GROUP_CHAT_MAX_MEMBERS, 30);
assert.equal(MANAGEMENT_TOOLS.find((tool) => tool.name === "create_group_chat").inputSchema.properties.member_ids.maxItems, 30);
const setPermissions = MANAGEMENT_TOOLS.find((tool) => tool.name === "set_member_permissions");
assert.deepEqual(setPermissions.inputSchema.properties.level.enum, ["ask_first", "play_it_safe", "act_on_its_own"]);

// --- Addressed by name ------------------------------------------------------
const members = [{ id: "mara", name: "Mara" }, { id: "rui", name: "Rui Santos" }, { id: "noor", name: "Noor" }, { id: "max-a", name: "Max Power" }, { id: "max-b", name: "Max Steel" }, { id: "al", name: "Al" }, { id: "cos", name: "Chief of Staff" }];
assert.deepEqual(namedMemberIds("what do you need Mara?", members), ["mara"], "the screenshot's message");
assert.deepEqual(namedMemberIds("mara's plan, then Rui", members), ["mara", "rui"], "lower case, possessive, first name, in order");
assert.deepEqual(namedMemberIds("Max, take a look", members), [], "a shared first name names nobody");
assert.deepEqual(namedMemberIds("Max Steel, take a look", members), ["max-b"], "the full name picks one");
assert.deepEqual(namedMemberIds("al the files", members), [], "names under three letters are ignored");
assert.deepEqual(namedMemberIds("ask the chief of staff", members), ["cos"]);
assert.deepEqual(namedMemberIds("mail mara@example.com or see https://x.dev/mara or `mara`", members), [], "addresses, links and code name nobody");
assert.deepEqual(namedMemberIds("Maraschino cherries", members), [], "whole words only");
assert.deepEqual(namedMemberIds("what's next?", members), []);

const group = { id: "g1", kind: "group", name: "Writing Room", memberIds: ["mara", "rui", "noor"], responder: { mode: "everyone" } };
const roster = members.filter((member) => group.memberIds.includes(member.id));
const bridge = resolveMentions("what do you need Mara?", roster, { byName: true });
assert.deepEqual(resolveResponderRecipients({ mentions: bridge, channel: group }), { rule: "named", memberIds: ["mara"], responder: null }, "the phone and pick route answer with Mara only");
assert.equal(resolveMentions("what do you need Mara?", roster).hasMentions, false, "agent replies and purposes stay as they were");
assert.deepEqual(resolveResponderRecipients({ mentions: resolveMentions("what does everyone need?", roster, { byName: true }), channel: group }).memberIds, group.memberIds, "no name, everyone as before");
assert.deepEqual(resolveMentions("@Noor and Mara", roster, { byName: true }).targetMemberIds, ["noor"], "an @mention wins over a plain name");

const desktop = resolveChannelMentionTargets("what do you need Mara?", group, members, { byName: true });
assert.equal(desktop.mode, "named");
assert.deepEqual(desktop.targetMemberIds, ["mara"]);
assert.equal(desktop.targetLabel, "@Mara");
assert.deepEqual(resolveResponderRecipients({ mentions: desktop, channel: group }).memberIds, ["mara"], "the desktop sends it to Mara only");
const followUp = resolveChannelMentionTargets("Noor, can you check this?", group, members, { byName: true, fallbackMemberIds: ["mara", "rui"] });
assert.deepEqual(followUp.targetMemberIds, ["noor"], "a thread follow-up that names a member goes to that member");
assert.deepEqual(resolveChannelMentionTargets("thanks all", group, members, { byName: true, fallbackMemberIds: ["mara", "rui"] }).targetMemberIds, ["mara", "rui"]);
assert.equal(resolveChannelMentionTargets("what do you need Mara?", group, members).hasMentions, false, "without byName nothing changes");
const lead = { ...group, responder: { mode: "lead", leadMemberId: "rui" } };
assert.deepEqual(resolveResponderRecipients({ mentions: resolveChannelMentionTargets("Noor?", lead, members, { byName: true }), channel: lead }).memberIds, ["noor"], "a name wins over the lead");

console.log("Leader management passed: Manage the team covers group chats, channels, routines and members' permissions (leaders from before included); grants beyond the acting member's own go to the person; group chats hold 30; a named member answers alone on desktop, thread, phone and pick paths.");
