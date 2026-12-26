// Settings › Access: an app is connected with chosen access and members
// (ADR-0359). Clicks the real page against a real bridge.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { startBridge, startBrowser, until } from "./lib/reliability-browser.mjs";
import { seedOwnedBrowserFixture } from "./lib/owned-bridge-fixture.mjs";

const bridge = await startBridge({ development: false });
const shots = ".codex-artifacts/access-settings";
let browser;
try {
  await mkdir(shots, { recursive: true });
  browser = await startBrowser();
  const members = ["Ana", "Ben", "Caro"].map((name) => ({ id: name.toLowerCase(), name, role: "Engineer", status: "online", workspace: bridge.directory, projects: [{ path: bridge.directory }], harness: { id: "autohand" } }));
  await seedOwnedBrowserFixture(bridge, browser, { members });
  await browser.navigate(`${bridge.origin}/settings/access`);
  const evaluate = (code) => browser.evaluate(code);
  const press = async (selector) => { await until(() => evaluate(`!!document.querySelector(${JSON.stringify(selector)})`), selector); await evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); const box = node.getBoundingClientRect(); const at = { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse', clientX: box.x + 5, clientY: box.y + 5 }; for (const type of ['pointerdown','mousedown','pointerup','mouseup','click']) node.dispatchEvent(new (type.startsWith('pointer') ? PointerEvent : MouseEvent)(type, at)); return true; })()`); };
  const choose = async (text) => { await until(() => evaluate(`[...document.querySelectorAll('[role=option],[role=menuitemcheckbox]')].some(node => node.innerText.startsWith(${JSON.stringify(text)}))`), `the choice ${text}`); await evaluate(`(() => { const node = [...document.querySelectorAll('[role=option],[role=menuitemcheckbox]')].find(row => row.innerText.startsWith(${JSON.stringify(text)})); node.focus(); node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()`); };
  await until(() => evaluate(`!!document.querySelector('[aria-label="MCP client name"]')`), "the form");
  await evaluate(`(() => { const input = document.querySelector('[aria-label="MCP client name"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Editor'); input.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await press('[aria-label="What it may do"]'); await until(() => evaluate(`!!document.querySelector('[role=option]')`), "the access choices"); await browser.screenshot(`${shots}/access.png`); await choose("Give work");
  await press('[aria-label^="Which members"]'); await choose("Ben"); await until(() => evaluate(`!!document.querySelector('[aria-label="Which members: Ben"]')`), "Ben is chosen"); await browser.screenshot(`${shots}/members.png`);
  await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await until(() => evaluate(`!document.querySelector('[role=menu]')`), "the members menu closes");
  await press('[aria-label^="Which tools"]'); await choose("Tasks"); await until(() => evaluate(`!!document.querySelector('[aria-label="Which tools: Tasks"]')`), "Tasks is chosen"); await new Promise((done) => setTimeout(done, 300)); await browser.screenshot(`${shots}/tools.png`);
  await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await until(() => evaluate(`!document.querySelector('[role=menu]')`), "the menu closes");
  await evaluate(`([...document.querySelectorAll('button')].find(node => node.textContent === 'Connect a client').click(), true)`);
  await until(() => evaluate(`!!document.querySelector('[data-testid=mcp-token-created]')`), "the token");
  const saved = (await bridge.api("/api/ownership/tokens")).data.tokens[0];
  assert.equal(saved.scope.access, "work"); assert.deepEqual(saved.scope.memberIds, ["ben"]); assert.deepEqual(saved.scope.groups, ["tasks"]);
  await until(() => evaluate(`document.body.innerText.includes('Give work · Ben · Tasks')`), "the row says what it may do");
  await browser.screenshot(`${shots}/connected.png`);
  await browser.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), true, "nothing overflows on a narrow window");
  await browser.screenshot(`${shots}/narrow.png`);
  console.log("PASS access settings: an app is connected with chosen access and members, and the row says so.");
} finally { await browser?.close(); await bridge.close(); }
