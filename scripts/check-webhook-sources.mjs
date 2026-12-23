#!/usr/bin/env node
// GitHub and Slack triggers and public addresses (ADR-0349). A real isolated
// bridge and a fake Squad API: signatures, event choice, retries, waiting and
// pausing, and that no secret leaves through a backup. No real accounts.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startBridge, until } from "./lib/reliability-browser.mjs";
import { createBridgeClient, createTools } from "../server/control-plane/runtime.mjs";
import { createPublicHooks, mintPublicHook } from "../server/routines/public-hooks.mjs";
import { parseSourceBody, readSourceEvent, signatureValid, sourceSettings } from "../server/routines/sources.mjs";

let passed = 0;
const ok = (value, label) => { assert.ok(value, label); passed += 1; };
const eq = (actual, expected, label) => { assert.deepEqual(actual, expected, label); passed += 1; };

// ---- signatures: GitHub's own published example, then Slack's ----
ok(signatureValid({ source: "github", secret: "It's a Secret to Everybody", raw: "Hello, World!", headers: { "x-hub-signature-256": "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17" } }), "GitHub's documented example verifies");
const slackSign = (secret, raw, stamp) => ({ "content-type": "application/json", "x-slack-request-timestamp": String(stamp), "x-slack-signature": `v0=${createHmac("sha256", secret).update(`v0:${stamp}:${raw}`).digest("hex")}` });
const githubSign = (secret, raw, event, delivery) => ({ "content-type": "application/json", "x-github-event": event, "x-github-delivery": delivery, "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}` });
const at = Date.now(), stamp = Math.floor(at / 1000);
const signed = { source: "slack", secret: "s", raw: "{}", headers: slackSign("s", "{}", stamp), receivedAt: at };
ok(signatureValid(signed), "a Slack signature verifies");
ok(!signatureValid({ ...signed, raw: "{ }" }), "a changed body does not");
ok(!signatureValid({ ...signed, receivedAt: at + 6 * 60_000 }), "an old Slack request does not");
ok(!signatureValid({ ...signed, secret: "" }) && !signatureValid({ ...signed, source: "github" }) && !signatureValid({ ...signed, source: "webhook" }), "no secret or no signature is never valid");

// ---- which events count ----
const everything = (source) => ({ source, events: sourceSettings({ source, events: ["issues.opened", "pull_request.opened", "pull_request.review_requested", "issue_comment.created", "push", "workflow_run.failed", "release.published", "app_mention", "message"] }).events });
const gh = (event, body, settings = everything("github")) => readSourceEvent(settings, { repository: { full_name: "o/r" }, sender: { login: "ana", type: "User" }, ...body }, { "x-github-event": event, "x-github-delivery": "d" });
eq(gh("issues", { action: "opened", issue: { number: 7, title: "Broken", body: null, labels: [] } }).details, { event: "issues.opened", repository: "o/r", by: "ana", number: 7, title: "Broken" }, "an issue is described briefly");
eq(["closed", "opened"].map((action) => gh("pull_request", { action, pull_request: { number: 1 } })?.event), [undefined, "pull_request.opened"], "only the chosen action counts");
eq(["success", "failure"].map((conclusion) => gh("workflow_run", { action: "completed", workflow_run: { conclusion } })?.event), [undefined, "workflow_run.failed"], "a passing workflow is not a failure");
eq([gh("push", { deleted: true, commits: [] }), gh("ping", {}), gh("issue_comment", { action: "created", sender: { type: "Bot" } })], [null, null, null], "a deleted branch, GitHub's ping and an app's comment start nothing");
eq(gh("push", { ref: "refs/heads/feature/x", commits: [{ id: "0123456789", message: "One\n\nmore" }] }).details.commits, ["01234567 One"], "commits are one line each");
const phrase = { ...everything("github"), contains: "URGENT" };
eq([gh("issues", { action: "opened", issue: { title: "urgent: down" } }, phrase)?.event, gh("issues", { action: "opened", issue: { title: "later" } }, phrase)], ["issues.opened", null], "the phrase filters without regard to case");
const slackEvent = (event) => readSourceEvent(everything("slack"), { type: "event_callback", event_id: "E", event: { type: "message", channel: "C", ts: "1.1", user: "U", text: "hi", ...event } });
eq([slackEvent({})?.key, slackEvent({ type: "app_mention" })?.key], ["slack:C:1.1", "slack:C:1.1"], "a mention that also arrives as a message is one delivery");
eq([slackEvent({ bot_id: "B" }), slackEvent({ type: "app_mention", bot_id: "B" }), slackEvent({ subtype: "message_changed" })], [null, null, null], "a bot's own message or an edit starts nothing");
eq(slackEvent({ subtype: "file_share", files: [{ name: "a.png" }] }).details.files, ["a.png"], "a shared file is a message");
eq(parseSourceBody(new URLSearchParams({ payload: '{"a":1}' }).toString(), { "content-type": "application/x-www-form-urlencoded" }), { a: 1 }, "GitHub's form body is read");
assert.throws(() => parseSourceBody("[]")); passed += 1;

// ---- the collector alone ----
{
  const calls = [], hook = { ...mintPublicHook(), kind: "github" };
  let holding = [hook], waiting = ["a", "b"].map((id) => ({ id, hookId: hook.id })), refuse = 0, missing = [];
  const fetchImpl = async (url, init) => {
    const { pathname } = new URL(url); calls.push(`${init.method} ${pathname}`);
    if (refuse) { refuse -= 1; return Response.json({ success: false, error: { code: "session_expired", message: "expired" } }, { status: 401 }); }
    if (pathname === "/v1/auth/exchange") return Response.json({ success: true, data: { token: "t", expiresAt: new Date(Date.now() + 3_600_000).toISOString() } });
    if (pathname === "/v1/hooks/collect") { const data = { events: waiting.slice(0, 1), missing }; missing = []; return Response.json({ success: true, data }); }
    if (pathname.startsWith("/v1/hooks/events/")) waiting = waiting.filter((event) => !pathname.endsWith(event.id));
    if (init.method === "PUT") assert.equal(init.body.includes(hook.secret), false, "only the secret's hash is sent");
    return Response.json({ success: true, data: {} });
  };
  let answer = "wait";
  const hooks = createPublicHooks({ mobileRelayIdentity: () => ({ token: "identity" }) }, { held: () => holding, deliver: async () => answer, fetchImpl });
  eq(await hooks.collect(), 0, "an event that must wait stays on the server"); eq(waiting.length, 2);
  answer = "done"; eq(await hooks.collect(), 2, "a backlog is worked through in one go");
  missing = [hook.id]; await hooks.collect(); ok(calls.includes(`PUT /v1/hooks/${hook.id}`), "an address the server dropped is registered again");
  await hooks.collect(); refuse = 1; await hooks.collect(); eq(calls.filter((call) => call.endsWith("/exchange")).length, 2, "an expired session is renewed once and the call repeated");
  hooks.sync(); holding = []; hooks.sync();
  await until(() => calls.includes(`DELETE /v1/hooks/${hook.id}`), "an address no automation holds is removed");
  const signedOut = createPublicHooks({ mobileRelayIdentity: () => null }, { held: () => [hook], deliver: async () => "done", fetchImpl });
  await assert.rejects(signedOut.register(hook), /Sign in/); passed += 1;
}

// ---- a real bridge ----
const cloud = { hooks: new Map(), events: [], down: false, missingRoute: false };
const api = createServer(async (req, res) => {
  let text = ""; for await (const chunk of req) text += chunk;
  const send = (status, value) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
  if (!req.url.startsWith("/v1/hooks") || cloud.missingRoute) return req.url === "/v1/auth/exchange" ? send(200, { success: true, data: { token: "t", expiresAt: new Date(Date.now() + 3_600_000).toISOString() } }) : send(404, { success: false, error: { code: "route_not_found", message: "Squad API route not found." } });
  if (cloud.down) return req.socket.destroy();
  const id = req.url.split("/")[3];
  if (req.method === "PUT") { cloud.hooks.set(id, JSON.parse(text)); return send(200, { success: true, data: { id } }); }
  if (req.url === "/v1/hooks/collect") { const { ids } = JSON.parse(text); return send(200, { success: true, data: { events: ids.map((hook) => cloud.events.find((event) => event.hookId === hook)).filter(Boolean), missing: ids.filter((hook) => !cloud.hooks.has(hook)) } }); }
  if (id === "events") cloud.events = cloud.events.filter((event) => event.id !== req.url.split("/")[4]); else cloud.hooks.delete(id);
  send(200, { success: true, data: {} });
});
await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
await mkdir(join(process.cwd(), ".codex-artifacts"), { recursive: true });
const workspace = await mkdtemp(join(process.cwd(), ".codex-artifacts/webhook-sources-"));
const bridge = await startBridge({ background: ["hooks"], prepare: async (directory) => {
  const entry = join(directory, "member.mjs");
  await writeFile(entry, `export class AutohandSDK { async start() {} async interrupt() {} async close() {}
    async *streamPrompt({message}) { yield {type:'message_start'}; if (message.includes('SLOW')) await new Promise(r => setTimeout(r, 1500)); yield {type:'message_end',content:'Read: ' + (/"title": "([^"]+)"/.exec(message)?.[1] || /"text": "([^"]+)"/.exec(message)?.[1] || 'nothing')}; } }`);
  return { AUTOHAND_AGENT_SDK_ENTRY: entry, AUTOHAND_AGENT_SDK_DIR: directory, AUTOHAND_SQUAD_API_URL: `http://127.0.0.1:${api.address().port}`, AUTOHAND_SQUAD_HOOK_POLL_MS: "500" };
} });
const post = async (path, raw, headers) => { const response = await fetch(bridge.origin + path, { method: "POST", headers, body: raw }); return { status: response.status, json: await response.json().catch(() => null) }; };
const routineOf = async (id) => (await bridge.api(`/api/routines/${id}`)).data;
const settled = (id, count) => until(async () => { const item = await routineOf(id); return item.runs.length === count && !item.activeRun ? item : false; }, `${count} finished run(s)`, 45_000);
try {
  const agent = { id: "hook-ana", name: "Ana", role: "Ops", workspace, projects: [{ path: workspace }], harness: { id: "autohand" } };
  await bridge.api(`/api/members/${agent.id}/channel-access`, "PUT", { agent, profile: "" });
  const make = async (title, extra = {}) => (await bridge.api("/api/routines", "POST", { memberId: agent.id, title, instructions: "Read it.", workspace, trigger: "webhook", enabled: true, ...extra })).data;
  const set = (id, body) => bridge.api(`/api/routines/${id}/webhook`, "PATCH", body);
  const routine = await make("Issues");
  eq([routine.webhook.source, routine.webhook.publicUrl], ["webhook", ""], "a new webhook is unchanged and private");
  const switched = (await set(routine.id, { source: "github" })).data;
  eq([switched.webhook.events, switched.description], [["issues.opened", "pull_request.opened"], "GitHub: issue opened, pull request opened"], "GitHub starts with its usual events");
  ok(!JSON.stringify(switched).includes("signingSecret"), "the routine itself never carries the signing secret");
  const secret = (await bridge.api(`/api/routines/${routine.id}/webhook`)).data.signingSecret; eq(secret.length, 43, "the person can copy GitHub's secret");

  const issue = (title, action = "opened") => JSON.stringify({ action, issue: { number: 1, title, body: "x".repeat(80_000) }, repository: { full_name: "o/r" }, sender: { login: "ana" } });
  const path = routine.webhook.path, first = issue("First");
  eq((await post(path, first, githubSign("wrong", first, "issues", "1"))).status, 401, "a wrong signature is refused");
  eq((await post(path, first, { "content-type": "application/json" })).status, 401, "so is none, although the URL is right");
  eq((await post(path, first, githubSign(secret, first, "issues", "1"))).status, 202, "a signed event over 64 KB starts a run");
  eq((await settled(routine.id, 1)).runs[0].reply, "Read: First", "the member reads the event");
  ok((await post(path, first, githubSign(secret, first, "issues", "1"))).json.data.ignored, "a retry of the same delivery is ignored");
  const closed = issue("Closed", "closed"); ok((await post(path, closed, githubSign(secret, closed, "issues", "2"))).json.data.ignored, "an event not chosen is ignored");
  eq((await routineOf(routine.id)).runs.length, 1, "neither started a run");

  // Public address.
  cloud.missingRoute = true; const early = await set(routine.id, { public: true }); eq([early.success, early.error], [false, "Public URLs are not available yet."], "a server without the feature says so");
  cloud.missingRoute = false; cloud.down = true; ok(/nothing was changed/.test((await set(routine.id, { public: true })).error), "offline changes nothing"); cloud.down = false;
  eq((await routineOf(routine.id)).webhook.publicUrl, "", "and no address is shown");
  const open = (await set(routine.id, { public: true })).data.webhook.publicUrl, hookId = open.split("/").at(-2);
  ok(cloud.hooks.get(hookId)?.kind === "github" && !JSON.stringify([...cloud.hooks]).includes(open.split("/").at(-1)) && !JSON.stringify([...cloud.hooks]).includes(secret), "the server knows neither the address's secret nor the signing secret");
  let next = 0; const arrive = (raw, headers, receivedAt = new Date().toISOString(), hook = hookId) => { const id = `event-${next += 1}`; cloud.events.push({ id, hookId: hook, headers, body: raw, receivedAt }); return id; };
  const forged = issue("Forged"), second = issue("Second");
  arrive(forged, githubSign("wrong", forged, "issues", "3")); arrive(second, githubSign(secret, second, "issues", "4")); arrive(second, githubSign(secret, second, "issues", "4"));
  eq((await settled(routine.id, 2)).runs[0].reply, "Read: Second", "a collected event starts a run; the forged one did not");
  await until(() => !cloud.events.length, "all three were finished with", 45_000);

  // Waiting, pausing, rotating.
  await bridge.api(`/api/routines/${routine.id}`, "PATCH", { instructions: "SLOW: read it." });
  const [a, b] = [issue("A"), issue("B")]; arrive(a, githubSign(secret, a, "issues", "5")); arrive(b, githubSign(secret, b, "issues", "6"));
  eq((await settled(routine.id, 4)).runs.map((run) => run.reply).slice(0, 2), ["Read: B", "Read: A"], "an event that arrives during a run waits its turn");
  const rotated = (await bridge.api(`/api/routines/${routine.id}/webhook/rotate`, "POST", {})).data.webhook;
  ok(rotated.publicUrl !== open && rotated.publicUrl.includes(hookId) && rotated.source === "github" && rotated.hasSecret, "New URL replaces both addresses and keeps the rest");
  await bridge.api(`/api/routines/${routine.id}`, "PATCH", { enabled: false });
  const paused = issue("Paused"); arrive(paused, githubSign(secret, paused, "issues", "7")); await until(() => !cloud.events.length, "a paused automation drops the event", 45_000);
  eq((await routineOf(routine.id)).runs.length, 4, "and starts nothing");

  // Slack.
  const slack = await make("Slack"); await set(slack.id, { source: "slack" });
  const message = (text, extra = {}) => JSON.stringify({ type: "event_callback", event: { type: "app_mention", channel: "C1", user: "U1", ts: `${text}.1`, text, ...extra } });
  const hello = message("hello"); eq((await post(slack.webhook.path, hello, slackSign("", hello, stamp))).status, 401, "nothing is accepted before Slack's signing secret is saved");
  await set(slack.id, { signingSecret: " slack-secret ", events: ["app_mention", "nonsense"] });
  eq([(await routineOf(slack.id)).webhook.events, (await bridge.api(`/api/routines/${slack.id}/webhook`)).data.signingSecret], [["app_mention"], ""], "unknown events are dropped and Slack's secret is never shown again");
  const now = Math.floor(Date.now() / 1000), check = JSON.stringify({ type: "url_verification", challenge: "word" });
  eq((await post(slack.webhook.path, check, slackSign("slack-secret", check, now))).json, { challenge: "word" }, "Slack's address check is answered");
  eq((await post(slack.webhook.path, hello, slackSign("slack-secret", hello, now))).status, 202, "a signed mention starts a run");
  eq((await settled(slack.id, 1)).runs[0].reply, "Read: hello");
  const slackHook = (await set(slack.id, { public: true })).data.webhook.publicUrl.split("/").at(-2), night = now - 8 * 3600, late = message("overnight");
  arrive(late, slackSign("slack-secret", late, night), new Date(night * 1000).toISOString(), slackHook);
  eq((await settled(slack.id, 2)).runs[0].reply, "Read: overnight", "a message sent while the computer slept is still accepted");

  // Plain webhook on a public address, and removal.
  const plain = await make("Plain"), plainHook = (await set(plain.id, { public: true })).data.webhook.publicUrl.split("/").at(-2);
  arrive('{"title":"plain"}', {}, undefined, plainHook); eq((await settled(plain.id, 1)).runs[0].reply, "Read: plain", "any JSON works on a public address");
  const exported = await createTools(createBridgeClient(bridge.origin)).export_member({ member_id: agent.id, format: "json" });
  const document = await (await fetch(exported.download_url)).text(), kept = (await routineOf(routine.id)).webhook;
  ok(document.includes(routine.id) && ![secret, "slack-secret", kept.path.split("/").at(-1), kept.publicUrl.split("/").at(-1), hookId].some((value) => document.includes(value)), "a backup carries the automation but none of its secrets");
  await bridge.api(`/api/routines/${plain.id}`, "DELETE"); await bridge.api(`/api/routines/${slack.id}`, "PATCH", { trigger: "schedule", schedule: { kind: "weekdays", days: [1], time: "09:00", timeZone: "UTC" } }); await set(routine.id, { public: false });
  await until(() => !cloud.hooks.size, "deleting, changing trigger and turning public off all remove the address", 45_000);
  console.log(`Webhook source checks passed (${passed}).`);
} catch (error) { console.error(bridge.logs.slice(-5000)); throw error; }
finally { await bridge.close(); api.close(); api.closeAllConnections(); await rm(workspace, { recursive: true, force: true }); }
