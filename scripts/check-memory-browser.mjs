import assert from 'node:assert/strict';
import { chmod, copyFile, mkdir, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { startBridge, startBrowser, until } from './lib/reliability-browser.mjs';
import { prepareModelRoutingFixture } from './lib/model-routing-fixtures.mjs';
import { seedOwnedBrowserFixture } from './lib/owned-bridge-fixture.mjs';

// The guard runs nothing from outside the check's folder (ADR-0302).
async function ownIndexBinary(directory) {
  const from = resolve(process.env.AUTOHAND_SQUAD_MEMORY_INDEX_BINARY || `daemon/target/debug/autohand-squad-daemon${process.platform === 'win32' ? '.exe' : ''}`);
  const to = join(directory, 'bin', basename(from));
  await mkdir(join(directory, 'bin'), { recursive: true });
  await copyFile(from, to); await chmod(to, 0o755);
  return to;
}

const packaged = process.argv.includes('--packaged');
const artifact = resolve('.codex-artifacts/memory-20261029', packaged ? 'packaged' : 'browser');
await mkdir(artifact, { recursive: true });
const bridge = await startBridge({ prepare: async directory => ({ ...await prepareModelRoutingFixture(directory), AUTOHAND_SQUAD_MEMORY_INDEX_BINARY: await ownIndexBinary(directory) }), ...(packaged ? { cwd: resolve('src-tauri/runtime'), development: false } : {}) });
let browser;
const date = '2026-10-29T00:00:00.000Z';
const topics = ['Design for keyboard navigation', 'Keep data migrations reversible', 'Verify source provenance', 'Check release artifacts', 'Use clear accessible names', 'Keep error recovery actionable', 'Preserve user drafts on failure', 'Record architectural decisions', 'Test the actual installed runtime', 'Keep private work scoped'];
const members = [['iris', 'Iris', 'Code reviewer', '#bb7ace'], ['eva', 'Eva', 'QA engineer', '#d28c46'], ['kai', 'Kai', 'DevOps engineer', '#4a9f88'], ['noah', 'Noah', 'Frontend developer', '#518cce'], ['nova', 'Nova', 'Product designer', '#ca7086']].map(([id, name, role, color]) => ({ id, name, role, color, workspace: process.cwd(), projects: [{ path: process.cwd() }], harness: { id: 'autohand' }, permissions: {}, memory: topics.map((text, index) => ({ id: `${id}-memory-${index}`, text: `${text}. ${name} applies this to ${index % 2 ? 'desktop releases' : 'Squad interfaces'}.`, at: date })), profileFiles: [{ section: 'memory', fileName: 'MEMORY.md', content: `# ${name}'s lessons\n\n${name} keeps findings grounded in observed runtime behavior.\n\nCheck assumptions before a handoff to another specialist.` }] }));
async function api(path, method, body) { const result = await bridge.api(path, method, body); assert(result.success, result.error || `${method} ${path}`); return result.data; }
async function settleGraphCamera() {
  // Allow the new camera transform to reach layout before observing the
  // finite CSS transition, then wait on its completion instead of a delay.
  await browser.evaluate("(async()=>{await new Promise(requestAnimationFrame);await Promise.all(document.querySelector('.memory-camera').getAnimations().map(animation=>animation.finished.catch(()=>{})));await new Promise(requestAnimationFrame);})()");
  await until(() => browser.evaluate("(()=>{const camera=document.querySelector('.memory-camera');return Boolean(camera&&!camera.getAnimations().some(animation=>animation.playState==='running'));})()"), 'graph camera is stationary before pointer input');
}
try {
  for (const member of members) await api(`/api/members/${member.id}/channel-access`, 'PUT', { agent: member, profile: '' });
  await api('/api/memory/settings', 'PATCH', { colors: Object.fromEntries(members.map(member => [member.id, member.color])) });
  for (let index = 0; index < 8; index++) await api('/api/memory', 'POST', { text: `Team principle ${index + 1}: ${topics[index]}.`, scope: 'team' });
  const snapshot = await api('/api/memory'); assert(snapshot.index.available, snapshot.index.error); assert(snapshot.records.length >= 60);
  const groups = await Promise.all(['Release practice', 'Product decisions', 'Working together'].map((name, index) => api('/api/memory/groups', 'POST', { name, color: ['#d28c46', '#518cce', '#bb7ace'][index] })));
  for (let index = 0; index < 12; index++) await api(`/api/memory/${encodeURIComponent(snapshot.records[index].id)}/metadata`, 'PATCH', { groupId: groups[index % groups.length].id, kind: index % 2 ? 'lesson' : 'decision', tags: ['verified'] });
  for (let index = 1; index < 5; index++) await api('/api/memory/links', 'POST', { from: snapshot.records[0].id, to: snapshot.records[index].id, relation: index === 4 ? 'contradicts' : 'supports', evidence: 'Fixture relationship verified by the release review.' });
  browser = await startBrowser({disableBackForwardCache:true});
  await seedOwnedBrowserFixture(bridge,browser);
  await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await browser.navigate(bridge.origin + '/memory');
  await until(() => browser.evaluate("document.querySelectorAll('[data-memory-node]').length > 60"), 'real collected graph renders', 30000);
  assert(await browser.evaluate("[...document.querySelectorAll('nav[aria-label=Workspace] button')].some(item=>item.textContent.trim()==='Memory')"));
  assert(await browser.evaluate("document.body.innerText.includes('TurboVec · local')"));
  await browser.screenshot(join(artifact, 'memory-graph-dark.png'));
  const originalZoom = await browser.evaluate("document.querySelector('[aria-label=\"Graph zoom\"]').textContent");
  await browser.click('Zoom in'); assert.notEqual(await browser.evaluate("document.querySelector('[aria-label=\"Graph zoom\"]').textContent"), originalZoom);
  await browser.click('Fit all memories'); await settleGraphCamera();
  const graphBounds = await browser.evaluate("(()=>{const rect=document.querySelector('[data-testid=\"memory-graph\"] svg').getBoundingClientRect();return{x:rect.x,y:rect.y,width:rect.width,height:rect.height};})()");
  const wheelZoom = await browser.evaluate("document.querySelector('[aria-label=\"Graph zoom\"]').textContent");
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: graphBounds.x + graphBounds.width / 2, y: graphBounds.y + graphBounds.height / 2, deltaX: 0, deltaY: -200 });
  await until(() => browser.evaluate(`document.querySelector('[aria-label="Graph zoom"]').textContent!==${JSON.stringify(wheelZoom)}`), 'wheel zoom is anchored on the graph');
  await settleGraphCamera();
  const beforePan = await browser.evaluate("document.querySelector('.memory-camera').getAttribute('transform')");
  await browser.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: graphBounds.x + 25, y: graphBounds.y + 25, button: 'left', clickCount: 1 });
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: graphBounds.x + 80, y: graphBounds.y + 55, button: 'left', buttons: 1 });
  await until(() => browser.evaluate(`document.querySelector('.memory-camera').getAttribute('transform')!==${JSON.stringify(beforePan)}`), 'pointer pan renders before release');
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: graphBounds.x + 80, y: graphBounds.y + 55, button: 'left', clickCount: 1 });
  assert.notEqual(await browser.evaluate("document.querySelector('.memory-camera').getAttribute('transform')"), beforePan, 'Pointer dragging pans the canvas');
  await browser.click('Fit all memories'); await settleGraphCamera();
  const target = snapshot.records.find(item => item.sourceType === 'team');
  const beforeDrag = await browser.evaluate(`(()=>{const node=document.querySelector('[data-memory-node=${JSON.stringify(target.id)}]');const point=new DOMPoint(0,0).matrixTransform(node.getScreenCTM());const hit=document.elementFromPoint(point.x,point.y)?.closest('[data-memory-node]')?.dataset.memoryNode;return{transform:node.getAttribute('transform'),x:point.x,y:point.y,hit};})()`);
  assert.equal(beforeDrag.hit, target.id, 'The pointer must reach the intended memory, not a label or the moving background');
  await browser.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: beforeDrag.x, y: beforeDrag.y, button: 'left', clickCount: 1 });
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: beforeDrag.x + 35, y: beforeDrag.y + 20, button: 'left', buttons: 1 });
  await until(() => browser.evaluate(`document.querySelector('[data-memory-node=${JSON.stringify(target.id)}]').getAttribute('transform')!==${JSON.stringify(beforeDrag.transform)}`), 'node movement renders before release');
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: beforeDrag.x + 35, y: beforeDrag.y + 20, button: 'left', clickCount: 1 });
  assert.notEqual(await browser.evaluate(`document.querySelector('[data-memory-node=${JSON.stringify(target.id)}]').getAttribute('transform')`), beforeDrag.transform, 'Memory nodes can be repositioned');
  await browser.click('Fit all memories'); await settleGraphCamera();
  await browser.evaluate(`document.querySelector('[data-memory-node=${JSON.stringify(target.id)}]').focus()`);
  await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await until(() => browser.evaluate("Boolean(document.querySelector('aside[aria-label=\"Memory details\"]'))"), 'keyboard opens memory inspector');
  assert(await browser.evaluate(`document.querySelector('aside[aria-label="Memory details"]').textContent.includes(${JSON.stringify(target.text)})`));
  await browser.click('Focus selected memory'); assert.equal(await browser.evaluate("document.querySelector('[aria-label=\"Graph zoom\"]').textContent"), '220%');
  await browser.screenshot(join(artifact, 'memory-inspector-dark.png'));
  const concurrentText = 'An agent corrected this memory while the person organized it.';
  await api(`/api/memory/${encodeURIComponent(target.id)}`, 'PATCH', { text: concurrentText });
  await browser.fill('input[aria-label="Memory title"]', 'Native release evidence');
  await browser.fill('input[aria-label="Memory tags"]', 'release, reviewed');
  await browser.click('Save changes');
  await until(async () => (await api(`/api/memory/${encodeURIComponent(target.id)}`)).title === 'Native release evidence', 'memory curation persists');
  await until(() => browser.evaluate("document.querySelector('aside[aria-label=\"Memory details\"] [role=status]')?.textContent==='Saved'"), 'memory curation save finishes in the UI');
  assert.equal((await api(`/api/memory/${encodeURIComponent(target.id)}`)).text, concurrentText, 'Organizing stale details never rewrites the source text');
  await browser.click('Edit text');
  await until(() => browser.evaluate("Boolean(document.querySelector('textarea[aria-label=\"Memory text\"]'))"), 'memory text editor opens');
  await browser.fill('textarea[aria-label="Memory text"]', 'An explicitly edited draft must survive a concurrent update.');
  await api(`/api/memory/${encodeURIComponent(target.id)}`, 'PATCH', { text: 'A newer remote correction must win.' });
  await browser.click('Save changes');
  await until(() => browser.evaluate("document.querySelector('aside[aria-label=\"Memory details\"] [role=alert]')?.textContent.includes('changed while you were editing')"), 'concurrent text edit is rejected and retains the draft');
  assert.equal(await browser.evaluate("document.querySelector('textarea[aria-label=\"Memory text\"]').value"), 'An explicitly edited draft must survive a concurrent update.');
  await browser.click('Refresh memories');
  await until(() => browser.evaluate("document.querySelector('aside[aria-label=\"Memory details\"]')?.textContent.includes('Reload current memory')"), 'current source available beside retained draft');
  await browser.click('Reload current memory');
  await browser.click('Close memory details');

  const choose = async (label, text) => {
    await browser.evaluate(`document.querySelector('[role=combobox][aria-label=${JSON.stringify(label)}]').click()`);
    await until(() => browser.evaluate(`[...document.querySelectorAll('[role=option]')].some(item=>item.textContent.trim()===${JSON.stringify(text)})`), `option ${text}`);
    await browser.evaluate(`[...document.querySelectorAll('[role=option]')].find(item=>item.textContent.trim()===${JSON.stringify(text)}).focus()`);
    await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  };
  await choose('Group graph by', 'Kind');
  await until(() => browser.evaluate("Boolean(document.querySelector('[data-memory-node=\"cluster:decision\"]'))"), 'kind grouping');
  await browser.screenshot(join(artifact, 'memory-kinds.png'));
  await browser.evaluate("document.querySelector('[role=switch][aria-label=\"Show text similarity\"]').click()");
  await until(() => browser.evaluate("document.querySelectorAll('line[stroke-dasharray]').length > 0"), 'real vector similarity edges', 30000);
  await browser.screenshot(join(artifact, 'memory-similarity.png'));
  await browser.evaluate("[...document.querySelectorAll('[role=tab]')].find(item=>item.textContent.trim()==='List').click()");
  await until(() => browser.evaluate("document.querySelectorAll('[data-memory-row]').length > 50"), 'list alternative');
  await browser.fill('input[aria-label="Search collective memory"]', 'Native release evidence');
  await until(() => browser.evaluate("document.querySelectorAll('[data-memory-row]').length > 0 && document.querySelectorAll('[data-memory-row]').length < 60"), 'real text search narrows list', 15000);
  assert(await browser.evaluate("document.querySelector('[data-memory-row]').textContent.includes('Native release evidence')"));
  await browser.screenshot(join(artifact, 'memory-list.png'));
  await browser.fill('input[aria-label="Search collective memory"]', 'zzzznosuchmemoryzzzz');
  await until(() => browser.evaluate("document.body.innerText.includes('No memories match this view')"), 'empty search');
  await browser.click('Clear filters');
  await browser.click('Add memory'); await browser.fill('textarea[aria-label="New memory"]', 'A browser-added memory survives a full restart.'); await browser.click('Save memory');
  await until(async () => (await api('/api/memory')).records.some(item => item.text === 'A browser-added memory survives a full restart.'), 'memory saved through UI');
  await browser.click('New group'); await browser.fill('input[aria-label="New group name"]', 'Browser collection'); await browser.click('Create');
  await until(async () => (await api('/api/memory')).groups.some(item => item.name === 'Browser collection'), 'group saved through UI');
  await browser.click('Memory settings');
  await until(() => browser.evaluate("Boolean(document.querySelector('[data-testid=\"memory-settings\"]'))"), 'collection settings route');
  assert.equal(await browser.evaluate('location.pathname'), '/settings/memory');
  const finder = await browser.evaluate("[...document.querySelectorAll('input')].find(item=>item.placeholder==='Find a setting')?.getAttribute('aria-label')");
  await browser.fill('input[placeholder="Find a setting"]', 'memory');
  assert(await browser.evaluate("Boolean(document.querySelector('[data-section=memory]'))"), 'Memory settings are discoverable by search');
  await browser.fill('input[placeholder="Find a setting"]', '');
  await browser.evaluate("document.querySelector('[role=switch][aria-label=\"Collect Profile Markdown\"]').click()");
  await browser.evaluate(`(()=>{const original=fetch.bind(window);window.__memoryFetch=original;window.fetch=(input,options)=>String(input).includes('/api/memory/settings')&&options?.method==='PATCH'&&window.__rejectMemorySave?Promise.resolve(new Response(JSON.stringify({success:false,error:'Fixture save failed'}),{status:409,headers:{'content-type':'application/json'}})):original(input,options);window.__rejectMemorySave=true;})()`);
  await browser.click('Save collection settings');
  await until(() => browser.evaluate("document.body.innerText.includes('Fixture save failed')"), 'failed setting retains draft');
  assert.equal((await api('/api/memory/settings')).profiles, true);
  assert.equal(await browser.evaluate("document.querySelector('[role=switch][aria-label=\"Collect Profile Markdown\"]').getAttribute('aria-checked')"), 'false');
  await browser.evaluate('window.__rejectMemorySave=false'); await browser.click('Save collection settings');
  await until(async () => (await api('/api/memory/settings')).profiles === false, 'source setting saved');
  await browser.screenshot(join(artifact, 'memory-settings.png'));
  // Close the old realm before the broker changes generation. A simultaneous
  // automatic ownership navigation and CDP navigation raced on Linux CI.
  await browser.close();browser=null;
  await bridge.restart();
  browser=await startBrowser({disableBackForwardCache:true});
  await seedOwnedBrowserFixture(bridge,browser);
  await browser.navigate(bridge.origin+'/settings/memory');
  await until(() => browser.evaluate("!document.getElementById('boot') && document.querySelector('[role=switch][aria-label=\"Collect Profile Markdown\"]')?.getAttribute('aria-checked')==='false'"), 'settings persist bridge and browser restart', 30000);
  await browser.click('Open collective memory');
  await until(() => browser.evaluate("Boolean(document.querySelector('[data-testid=\"memory-page\"]'))"), 'return to memory');
  assert(!(await api('/api/memory')).records.some(item => item.sourceType === 'profile'));
  assert((await api('/api/memory')).records.some(item => item.text === 'A browser-added memory survives a full restart.'));
  await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
  await browser.screenshot(join(artifact, 'memory-graph-light.png'));
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 430, height: 932, deviceScaleFactor: 1, mobile: true });
  await browser.screenshot(join(artifact, 'memory-mobile.png'));
  assert(await browser.evaluate('document.documentElement.scrollWidth<=window.innerWidth+1'), 'Memory must not overflow horizontally on mobile');
  assert.equal(await browser.evaluate("getComputedStyle(document.querySelector('.memory-camera')).transitionDuration"), '0s', 'Reduced motion suppresses graph camera transitions');
  assert.deepEqual(browser.errors, []);
  console.log('Memory browser checks passed: graph interaction, grouping, vector links, list/search, edit/create/group, settings failure/restart, light/dark/mobile/reduced motion.');
} catch (failure) {
  if (browser) { await browser.screenshot(join(artifact, 'failure.png')).catch(() => {}); console.error(await browser.evaluate('document.body.innerText').catch(() => 'No rendered page')); }
  console.error(bridge.logs.slice(-5000)); throw failure;
} finally { await browser?.close(); await bridge.close(); }
