// The bridge still owns the observation setting. Only the observation
// results are simulated to exercise fallback, missing folders and wrapping.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { startBridge, startBrowser, until } from "./lib/reliability-browser.mjs";
import { seedOwnedBrowserFixture } from "./lib/owned-bridge-fixture.mjs";

const bridge = await startBridge({ development: false });
const shots = ".codex-artifacts/settings-notices";
let browser;
try {
  await mkdir(shots, { recursive: true });
  browser = await startBrowser();
  const members = Array.from({ length: 15 }, (_, index) => ({
    id: `review-${index}`, name: `Reviewer ${index + 1}`, role: "Reviewer", status: "online",
    workspace: bridge.directory, projects: [{ path: bridge.directory }], harness: { id: "autohand" },
  }));
  const observations = members.map(({ id }) => ({
    memberId: id, error: "Automatic model review is unavailable for this Autohand provider.",
    status: "unsupported", reviewMode: "local-marker", errorKind: "inference_destination_blocked",
  }));
  observations.push({ ...observations[0] }, { memberId: members[2].id, error: "ENOENT: realpath '/example/old-project'" });
  await seedOwnedBrowserFixture(bridge, browser, { members });
  await browser.send("Page.addScriptToEvaluateOnNewDocument", { source: `
    const original = window.fetch.bind(window);
    window.fetch = (input, options) => {
      const url = new URL(typeof input === 'string' ? input : input.url, location.origin);
      if (url.pathname !== '/api/project-observer') return original(input, options);
      return Promise.resolve(Response.json({ success: true, data: { running: true, settings: { observeAssignedProjects: true }, observations: ${JSON.stringify(observations)} } }));
    };
  ` });
  await browser.navigate(bridge.origin + "/settings/improvement");
  await until(() => browser.evaluate(`document.querySelectorAll('.settings-notice').length === 2`), "grouped notices");
  const visible = () => browser.evaluate(`document.querySelector('[data-testid=settings-section]').innerText`);
  assert.match(await visible(), /Local checks only/);
  assert.match(await visible(), /15 members/);
  assert.doesNotMatch(await visible(), /Reviewer 1|ENOENT|Watching assigned/);
  await browser.screenshot(`${shots}/summary.png`);
  await browser.evaluate(`document.querySelectorAll('.settings-notice button').forEach(button => button.click())`);
  await until(async () => (await visible()).includes("Reviewer 15"), "names available on demand");
  assert.match(await visible(), /old-project/);
  await browser.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await browser.evaluate("document.querySelector('.settings-notice').scrollIntoView({block:'center'})");
  assert.equal(await browser.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), true);
  await browser.screenshot(`${shots}/details.png`);
  console.log("PASS inline notices, deduplicated members, local checks, missing folder and mobile details");
} finally {
  await browser?.close();
  await bridge.close();
}
