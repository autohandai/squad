// A real owner worker, its managed MCP connection and the built desktop UI.
// Only the model is a stand-in. No installed members or accounts are used.
import assert from 'node:assert/strict';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startBridge, startBrowser, until, delay } from './lib/reliability-browser.mjs';
import { seedOwnedBrowserFixture } from './lib/owned-bridge-fixture.mjs';

const base = '/api/teammate-suggestions';
const bridge = await startBridge({
  background: ['teammates'], development: false,
  prepare: async directory => {
    const entry = join(directory, 'teammate-sdk.mjs');
    await writeFile(entry, `
      import { readFileSync, existsSync, writeFileSync } from 'node:fs';
      const trigger = ${JSON.stringify(join(directory, 'suggest'))};
      export class AutohandSDK {
        constructor(options) { this.options = options; }
        async start() {
          const config = JSON.parse(readFileSync(this.options.envVars.AUTOHAND_CONFIG, 'utf8'));
          this.team = config.mcp.servers.find(server => server.name === 'autohand-squad');
        }
        async *streamPrompt() {
          if (existsSync(trigger)) {
            const other = readFileSync(trigger, 'utf8');
            const args = { role:'Localization editor', name:'Sol', description:'Review translated product labels.', reason:'Each launch needs a second pass over translations.' };
            const { AUTOHAND_SQUAD_TEAM_URL, AUTOHAND_SQUAD_TEAM_TOKEN } = this.team.env;
            const response = await fetch(AUTOHAND_SQUAD_TEAM_URL, {
              method:'POST', headers:{'content-type':'application/json','x-squad-team-token':AUTOHAND_SQUAD_TEAM_TOKEN},
              body:JSON.stringify({jsonrpc:'2.0',id:7,method:'tools/call',params:other ? JSON.parse(other) : {name:'squad_suggest_teammate',arguments:args}}),
            });
            writeFileSync(trigger + '.result', await response.text());
          }
          yield { type:'message_end', content:'Completed the requested work.' };
        }
        async interrupt() {}
        async close() {}
      }
    `);
    return { AUTOHAND_AGENT_SDK_ENTRY: entry, AUTOHAND_AGENT_SDK_DIR: directory };
  },
});

const chief = { id: 'fixture-chief', name: 'Toni', role: 'Coordinator', workspace: bridge.project,
  projects: [{ path: bridge.project }], status: 'online', harness: { id: 'autohand' }, permissions: { permissionMode: 'unrestricted' } };
async function complete(requestId, prompt) {
  const response = await fetch(bridge.origin + '/api/chat', {
    method: 'POST', headers: { ...await bridge.headers(), origin: bridge.origin },
    body: JSON.stringify({ agentId: chief.id, agent: chief, workspace: bridge.project, profile: 'Fixture coordinator.', requestId, prompt, personTyped: prompt }),
  });
  const turn = await response.json();
  assert.equal(turn.success, true, JSON.stringify(turn));
}
const snapshot = async () => {
  const result = await bridge.api(base);
  assert.equal(result.success, true, JSON.stringify(result));
  return result.data;
};
const roster = async () => Object.values((await bridge.api('/api/channels')).data.agentChannelAccess).map(row => row.agent);
let browser;
const wait = (expr, label) => until(() => browser.evaluate(expr), label, 20000);
const click = selector => browser.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
const shot = async name => {
  await delay(300);
  await browser.screenshot('.codex-artifacts/teammates/' + name + '.png');
};
try {
  const registered = await bridge.api('/api/members/' + chief.id + '/channel-access', 'PUT', { agent: chief, profile: '', profilePatch: {} });
  assert.equal(registered.success, true, JSON.stringify(registered));
  assert.equal((await snapshot()).enabled, true);
  await complete('review-1', 'Review PR 123 for regressions.');
  await complete('review-2', 'Please inspect the pull request for the importer.');
  assert.deepEqual((await bridge.api(base + '/scan', 'POST', {})).data.suggestions, []);
  await complete('review-3', 'Check the diff for mistakes.');
  const draft = await until(async () => (await snapshot()).suggestions[0], 'automatic suggestion without a window', 15000);
  assert.equal(draft.count, 3);
  assert.equal(draft.role, 'Code reviewer');
  assert.equal((await roster()).length, 1);
  await bridge.restart();
  assert.equal((await snapshot()).suggestions[0].id, draft.id);

  browser = await startBrowser({ disableBackForwardCache: true });
  await seedOwnedBrowserFixture(bridge, browser);
  await browser.navigate(bridge.origin + '/work?view=needs-you');
  await wait("document.querySelector('[data-decision-kind=teammate]')?.textContent.includes('Code reviewer')", 'recovered Inbox row');
  await writeFile(join(bridge.directory, 'suggest'), '');
  await complete('check-locale', 'Prepare the next launch.');
  const result = JSON.parse(await readFile(join(bridge.directory, 'suggest.result'), 'utf8'));
  assert.equal(result.data?.structuredContent?.status, 'proposed', JSON.stringify(result));
  await wait("document.querySelectorAll('[data-decision-kind=teammate]').length === 2", 'MCP suggestion appears via the open stream');
  assert.equal((await roster()).length, 1);
  await shot('inbox');
  await click('[data-decision-id="' + draft.id + '"]');
  await wait("document.querySelector('#teammate-role')?.value === 'Code reviewer'", 'review suggested role');
  await shot('review');
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 730, deviceScaleFactor: 1, mobile: true });
  await wait("document.querySelector('[role=dialog]').scrollWidth <= document.querySelector('[role=dialog]').clientWidth + 1", 'narrow review fits');
  await shot('narrow');
  await browser.send('Emulation.clearDeviceMetricsOverride');
  await browser.evaluate("document.querySelector('#teammate-name').select()");
  await browser.send('Input.insertText', { text: 'Rosa' });
  await click('[role=dialog] button[type=submit]');
  const created = await until(async () => (await roster()).find(member => member.name === 'Rosa'), 'edited member created');
  await wait('location.href.includes(' + JSON.stringify(created.id) + ')', 'new chat opens');
  assert.equal(created.permissions.permissionMode, 'interactive');
  assert.equal(created.permissions.ladderLevel, 'suggest-commands');
  assert.equal(created.workspace || '', '');
  assert.deepEqual(created.projects, []);
  assert.equal(created.role, 'Code reviewer');
  assert.equal((await bridge.api(base + '/' + draft.id + '/accept', 'POST', {})).data.memberId, created.id);
  assert.equal((await roster()).length, 2);
  await browser.navigate(bridge.origin + '/settings/improvement');
  await wait("document.querySelector('#suggest-teammates')?.getAttribute('aria-checked') === 'true'", 'server setting');
  await wait("document.body.innerText.includes('Review suggestion')", 'manual review available');
  await shot('settings');
  await browser.evaluate("[...document.querySelectorAll('button')].find(button => button.textContent.includes('Review suggestion')).click()");
  await wait("document.querySelector('[role=dialog]')?.textContent.includes('Suggested by Toni')", 'attributed MCP draft');
  await browser.evaluate("[...document.querySelectorAll('[role=dialog] button')].find(button => button.textContent.includes('Dismiss')).click()");
  await until(async () => (await snapshot()).suggestions.length === 0, 'dismiss saved');
  await wait("!document.querySelector('#suggest-teammates').disabled", 'decision saved');
  await browser.evaluate("[...document.querySelectorAll('button')].find(button => button.textContent.includes('Check now')).click()");
  await wait("document.body.innerText.includes('No suggestions waiting.') && !document.querySelector('#suggest-teammates').disabled", 'check now');
  await click('#suggest-teammates');
  await until(async () => !(await snapshot()).enabled, 'switched off');
  // A change the member may not make alone (ADR-0357): nobody is watching this
  // reply, so it waits in Inbox, and the person's Allow there makes it.
  const askRoom = async (name) => {
    await writeFile(join(bridge.directory, 'suggest'), JSON.stringify({ name: 'squad_create_group_chat', arguments: { name, member_ids: [chief.id, created.id], request_id: name } }));
    await complete('change-' + name, 'Open a group chat for ' + name + '.');
    return JSON.parse(await readFile(join(bridge.directory, 'suggest.result'), 'utf8')).data?.structuredContent;
  };
  const settledProfile = (await bridge.api('/api/control-plane/members/' + chief.id)).data;
  const limited = await bridge.api('/api/control-plane/members/' + chief.id, 'PATCH', { permissions: { level: 'ask_first', manage_team: false }, expectedRevision: settledProfile.revision });
  assert.equal(limited.success, true, JSON.stringify(limited));
  await browser.navigate(bridge.origin + '/work?view=needs-you');
  const rooms = async () => (await bridge.api('/api/group-chats')).data;
  const asked = await askRoom('Launch notes');
  assert.equal(asked?.status, 'waiting_for_person', JSON.stringify(asked));
  await wait("document.querySelector('[data-decision-kind=change]')?.textContent.includes('Create group chat: Launch notes')", 'the request appears in the open Inbox');
  await shot('change-inbox');
  assert.ok(!JSON.stringify(await rooms()).includes('Launch notes'), 'nothing is made before the answer');
  await click('[data-decision-kind=change]');
  await wait("document.querySelector('[data-testid=member-request]')?.innerText.includes('Toni, Rosa')", 'the review names the members');
  await shot('change-review');
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 730, deviceScaleFactor: 1, mobile: true });
  await wait("(d => d.scrollWidth <= d.clientWidth + 1)(document.querySelector('[role=dialog]'))", 'narrow request fits');
  await shot('change-narrow');
  await browser.send('Emulation.clearDeviceMetricsOverride');
  await browser.evaluate("[...document.querySelectorAll('[role=dialog] button')].find(button => button.textContent === 'Allow once').click()");
  await until(async () => JSON.stringify(await rooms()).includes('Launch notes'), 'Allow makes the group chat');
  await wait("!document.querySelector('[role=dialog]') && !document.querySelector('[data-decision-kind=change]')", 'the row leaves Inbox');
  await askRoom('Second room');
  await wait("!!document.querySelector('[data-decision-kind=change]')", 'a second request');
  await click('[data-decision-kind=change]');
  await wait("!!document.querySelector('[data-testid=member-request]')", 'its review');
  await browser.evaluate("[...document.querySelectorAll('[role=dialog] button')].find(button => button.textContent === 'Deny').click()");
  await wait("!document.querySelector('[role=dialog]') && !document.querySelector('[data-decision-kind=change]')", 'Deny clears it');
  assert.ok(!JSON.stringify(await rooms()).includes('Second room'), 'Deny makes nothing');
  await browser.close();
  browser = null;
  await bridge.restart();
  assert.equal((await snapshot()).enabled, false);
  assert.equal((await roster()).length, 2);
  console.log('PASS: headless activity, restart, managed MCP, live Inbox, narrow review, edited creation, retry, dismissal, saved off, and a requested change allowed and denied from Inbox.');
} catch (err) {
  if (browser) {
    console.error(await browser.evaluate('document.body.innerText.slice(-1000)').catch(() => ''));
    await shot('failure').catch(() => {});
  }
  console.error(bridge.logs.slice(-1800));
  throw err;
} finally {
  await browser?.close();
  await bridge.close();
}
