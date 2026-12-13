// Whether members may review assigned projects is the person's choice, kept on
// the server. Opening Squad in any window must never change it: reviews spend
// model usage. Real app and bridge; the guard keeps the observer unstarted.
import assert from 'node:assert/strict';
import { initialAgents } from '../src/data.js';
import { startBridge, startBrowser, until } from './lib/reliability-browser.mjs';
import { seedOwnedBrowserFixture } from './lib/owned-bridge-fixture.mjs';

const bridge = await startBridge(); let browser;
const server = async () => (await bridge.api('/api/project-observer')).data;
const save = (observeAssignedProjects) => bridge.api('/api/project-observer', 'PUT', { settings: { observeAssignedProjects }, members: [] });
// So the next publish seen is the window's own.
const forgetMembers = () => bridge.api('/api/project-observer', 'PUT', { members: [] });
const member = { ...initialAgents[0], id: 'observer-setting', name: 'Eva', workspace: bridge.project, projects: [{ path: bridge.project }] };
// A window that has never saved anything, or one whose stored choice is given.
async function open(stored) {
  await browser?.close();
  browser = await startBrowser();
  await forgetMembers();
  const { storageKey } = await seedOwnedBrowserFixture(bridge, browser, { members: [member] });
  // Once only, so a reload sees what the page itself left there.
  if (stored) await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.origin === ${JSON.stringify(bridge.origin)} && !localStorage.getItem('observer.seeded')) { localStorage.setItem('observer.seeded', '1'); localStorage.setItem(${JSON.stringify(`autohandSquad.owner.v1.${storageKey}.${encodeURIComponent('autohandSquad.v1.improvement')}`)}, ${JSON.stringify(JSON.stringify(stored))}); }` });
  await browser.navigate(`${bridge.origin}/settings?section=improvement`);
  await until(async () => (await server()).members.some((row) => row.id === member.id), 'the page publishes its members');
  await new Promise((done) => setTimeout(done, 1500));
}
const shown = () => browser.evaluate(`document.querySelector('#observe-projects')?.getAttribute('aria-checked')`);
async function click() {
  await until(() => browser.evaluate(`Boolean(document.querySelector('#observe-projects')) && !document.querySelector('#observe-projects').disabled`), 'the switch is ready');
  await browser.evaluate(`document.querySelector('#observe-projects').click()`);
}
try {
  // Nothing chosen yet: an off from an earlier version, kept only in the
  // window, reaches the server.
  await open({ enabled: true, applyAutomatically: true, observeAssignedProjects: false });
  await until(async () => (await server()).settings.observeAssignedProjects === false, "a window's earlier off reaches the server");

  await save(false);
  await open();
  assert.equal((await server()).settings.observeAssignedProjects, false, 'opening a window with nothing stored leaves a saved off alone');
  await until(async () => await shown() === 'false', 'and shows it as off');

  await click();
  await until(async () => (await server()).settings.observeAssignedProjects === true, 'turning it on reaches the server');
  await until(async () => await shown() === 'true', 'and shows');
  await open();
  assert.equal((await server()).settings.observeAssignedProjects, true, 'another window keeps it on');
  await click();
  await until(async () => (await server()).settings.observeAssignedProjects === false, 'turning it off reaches the server');
  await open({ enabled: true, applyAutomatically: true, observeAssignedProjects: true });
  assert.equal((await server()).settings.observeAssignedProjects, false, 'a window that stored on before does not turn it back on');

  // An off from an earlier version lived only in the window: the switch has
  // been used since, so it changes nothing.
  await click();
  await until(async () => (await server()).settings.observeAssignedProjects === true, 'on again');
  await open({ enabled: true, applyAutomatically: true, observeAssignedProjects: false });
  assert.equal((await server()).settings.observeAssignedProjects, true, "a window's earlier off does not undo a later choice");
  assert.equal((await server()).running, false, 'the guard kept the observer unstarted throughout');
  assert.deepEqual(browser.errors, []);
  console.log('PASS opening Squad never changes the observer setting; only the switch does, from any window, and an earlier off counts only until it is used.');
} finally { await browser?.close(); await bridge.close(); }
