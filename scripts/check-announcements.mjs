import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAnnouncements } from "../server/announcements.mjs";
import { createWhatsNew, highlightsOf, newerRelease } from "../server/whats-new.mjs";
import { startBridge, until } from "./lib/reliability-browser.mjs";

let credential = "fixture-only-no-provider", redirect = false, failed = false;
const calls = [];
const upstream = createServer(async (req, res) => {
  let body = ""; for await (const chunk of req) body += chunk;
  calls.push({ url: req.url, authorization: req.headers.authorization, body: body ? JSON.parse(body) : undefined });
  if (redirect) { res.writeHead(302, { location: "https://example.test/" }); res.end(); return; }
  if (failed) { res.writeHead(503); res.end(); return; }
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(req.method === "GET" ? { announcements: [{ id: "squad-news", title: "News", description: "A Squad update.", placement: "modal", ctaUrl: "javascript:alert(1)", steps: [{ type: "image", mediaUrl: "https://media.autohand.ai/squad.png", ctaUrl: "file:///private" }] }] } : { ok: true }));
});
await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${upstream.address().port}`;
let bridge;
// What's new after an update (ADR-0366).
const installed = await mkdtemp(join(tmpdir(), "squad-whats-new-"));
try {
  const changelog = "# Changelog\n\n## [Unreleased]\n\n## [0.2.0] - 2027-01-01\n\n### Highlights\n\n- **Pick up on your phone.** Your chats\n  [follow you](https://example.test).\n- Only `words`, with **some** bold.\n\n### Added\n\n- Something else.\n\n## [0.1.9] - 2026-12-01\n\n### Fixed\n\n- One.\n- Two.\n";
  assert.deepEqual(highlightsOf(changelog, "0.2.0"), [{ title: "Pick up on your phone", description: "Your chats follow you." }, { title: "", description: "Only words, with some bold." }]);
  assert.deepEqual(highlightsOf(changelog, "0.1.9").map(row => row.description), ["One.", "Two."], "a version without highlights shows its first changes");
  assert.deepEqual([newerRelease("0.2.0", "0.1.9"), newerRelease("0.2.0", "0.2.0"), newerRelease("0.1.10", "0.1.9"), newerRelease("0.1.9", "0.2.0"), newerRelease("0.2.0-canary.1", "0.1.9"), newerRelease("0.2.0", "0.2.0-canary.1")], [true, false, true, false, false, true]);
  const file = join(installed, "squad", "whats-new.json"), start = (version, hasSquad = true, rootDir = installed) => createWhatsNew({ file, hasSquad, version, rootDir });
  assert.equal(start("0.2.0").item(), null, "a checkout has no app information and says nothing");
  await writeFile(join(installed, "APP_INFO.json"), JSON.stringify({ changelog }));
  assert.equal(start("0.2.0").item().highlights.length, 2, "the first version with this feature greets a Squad that was here before it");
  assert.equal(start("0.1.9", false).item(), null, "nothing is new to a new install");
  const updated = start("0.2.0"), item = updated.item();
  assert.equal(item.id, "whats-new-0-2-0"); assert.equal(item.placement, "modal");
  let sent = 0, offline = false;
  const news = createAnnouncements({ token: () => "fixture", version: "0.2.0", baseUrl: "http://127.0.0.1:9", whatsNew: updated, fetchImpl: async () => { sent += 1; if (offline) throw Error("offline"); return Response.json({ announcements: [{ id: "news", title: "News" }] }); } });
  assert.deepEqual((await news.list()).announcements.map(row => row.id), ["whats-new-0-2-0", "news"]);
  assert.deepEqual((await news.list({ platform: "ios", version: "0.2.0" })).announcements.map(row => row.id), ["news"], "a phone has its own version");
  offline = true;
  const alone = await news.list(); assert.equal(alone.announcements.length, 1, "it needs no network"); assert.match(alone.error, /offline/); offline = false;
  const reached = sent; await news.act(item.id, "seen", 0); assert.ok(updated.item(), "reading is not dismissing");
  await news.act(item.id, "dismiss"); assert.equal(updated.item(), null); assert.equal(sent, reached, "it is this computer's own, nothing is sent");
  assert.equal(JSON.parse(await readFile(file, "utf8")).seen, "0.2.0"); assert.equal(start("0.2.0").item(), null, "still gone after a restart");
  const service = createAnnouncements({ token: () => credential, version: "0.1.16", platform: "darwin", baseUrl: origin });
  const result = await service.list();
  assert.equal(result.announcements[0].ctaUrl, "");
  assert.equal(result.announcements[0].steps[0].ctaUrl, "");
  assert.equal(calls[0].authorization, `Bearer ${credential}`);
  const query = new URL(calls[0].url, origin);
  assert.equal(query.searchParams.get("clientType"), "squad");
  assert.equal(query.searchParams.get("appVersion"), "0.1.16");
  assert.equal(query.searchParams.get("platform"), "macos");
  assert(!JSON.stringify(result).includes(credential));
  await service.list({ platform: "ios", version: "0.2.0" });
  const mobileQuery = new URL(calls.at(-1).url, origin);
  assert.equal(mobileQuery.searchParams.get("platform"), "ios");
  assert.equal(mobileQuery.searchParams.get("appVersion"), "0.2.0");
  await service.act("squad-news", "seen", 2);
  assert.deepEqual(calls.at(-1).body, { lastStep: 2 });
  await assert.rejects(service.act("../escape", "dismiss"), /Invalid/);
  credential = "";
  const before = calls.length; assert.deepEqual(await service.list(), { announcements: [] }); assert.equal(calls.length, before);
  credential = "fixture-only-no-provider";
  redirect = true; await assert.rejects(service.list()); redirect = false;
  const changing = createAnnouncements({ token: () => credential, version: "0.1.16", baseUrl: origin, fetchImpl: async () => { credential = "other-account"; return Response.json({ announcements: [] }); } });
  await assert.rejects(changing.list(), /account changed/);

  bridge = await startBridge({ prepare: async () => ({ AUTOHAND_API_URL: origin }) });
  const feed = await bridge.api("/api/announcements");
  assert.equal(feed.status, 200); assert.equal(feed.data.announcements[0].title, "News");
  const seen = await bridge.api("/api/announcements/squad-news/seen", "POST", { lastStep: 1 });
  assert.equal(seen.status, 200); assert.equal(calls.at(-1).body.lastStep, 1);
  failed = true;
  assert.equal((await bridge.api("/api/announcements/squad-news/dismiss", "POST", {})).status, 502);
  failed = false;
  assert.equal((await bridge.api("/api/announcements/squad-news/dismiss", "POST", {})).data.ok, true);
  await writeFile(join(bridge.directory, "config.json"), "{}");
  await until(async () => (await bridge.api('/api/ownership/context')).data.state === 'signed_out', 'announcement account revoked');
  assert.equal((await bridge.api("/api/announcements")).status, 401, 'signed-out clients cannot reach a private feed');
  console.log("PASS what's new once per update; real bridge feed/seen/dismiss, Squad/version/platform targeting, server-only auth, account changes/sign-out, safe URLs, redirect refusal and failed-dismiss retry. Upstream API fixture only.");
} finally { await rm(installed, { recursive: true, force: true }); await bridge?.close(); await new Promise(resolve => upstream.close(resolve)); }
