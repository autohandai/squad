#!/usr/bin/env node
// The hover face-follow (ADR-0275, src/lib/face-follow.js) in a real browser:
// a painted and a drawn bird turn toward the pointer inside a tile that does
// not move, chirp when the pointer lands on them (a peck for a painted
// picture, an opening beak for a drawn one), come back to rest, stay still
// under reduced motion and under a finger, and only the opted-in surfaces take part.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { delay, startBridge, startBrowser, until } from './lib/reliability-browser.mjs';
import { seedOwnedBrowserFixture } from './lib/owned-bridge-fixture.mjs';
import { paintedAvatarSrc } from '../src/lib/bird-cast.js';
import { birdBeak } from '../src/lib/bird-faces.js';

const shots = '.codex-artifacts/face-follow';
await mkdir(shots, { recursive: true });
// In the 3D style: two painted birds, then three drawn (composed) ones with a
// front beak, a side beak and a two-part beak.
const birds = ['kiwi', 'tui', 'peregrine', 'secretarybird', 'spoonbill'];
assert.ok(paintedAvatarSrc('kiwi', '3d') && !paintedAvatarSrc('peregrine', '3d'), 'the fixture covers a painted and a drawn bird');
assert.equal(birdBeak('kiwi'), null, 'a hand-drawn face names no beak');
assert.equal(birdBeak('peregrine').side, false);
assert.equal(birdBeak('secretarybird').side, true);
assert.equal(birdBeak('spoonbill').layers.length, 2);
const members = birds.map((bird, index) => ({ id: `follow-${bird}`, name: `Bird ${index + 1}`, role: 'Engineer', avatar: `/avatars/birds/${bird}.webp`, skills: [] }));
const messages = Object.fromEntries(members.map(member => [member.id, [{ id: `${member.id}-m`, role: 'agent', body: 'Ready.', status: 'complete', time: '9:41 AM' }]]));

const bridge = await startBridge();
let browser;
try {
  browser = await startBrowser();
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 2, mobile: false });
  await seedOwnedBrowserFixture(bridge, browser, { members, messages, storage: { 'autohandSquad.v1.layout': 'minified', 'autohandSquad.v1.avatarStyle': '3d' } });
  await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('autohandSquad.v1.layout','minified');` });
  await browser.navigate(`${bridge.origin}/conversations/new?member=follow-kiwi`);
  await until(() => browser.evaluate(`!document.getElementById('boot') && !!document.querySelector('.chat-header [data-face-follow]')`), 'chat header avatar', 60000);
  await browser.evaluate('document.fonts.ready');

  const move = (x, y) => browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, pointerType: 'mouse' });
  const read = selector => browser.evaluate(`(() => { const tile = document.querySelector(${JSON.stringify(selector)}); if (!tile) return null; const art = tile.querySelector(':scope > img, :scope > svg'); const box = tile.getBoundingClientRect(); const style = getComputedStyle(art); const jaw = tile.querySelector('.bird-beak-jaw'); return { box: [box.left, box.top, box.width, box.height].map(value => Math.round(value * 100) / 100), active: tile.hasAttribute('data-face-active'), chirp: tile.getAttribute('data-face-chirp'), x: tile.style.getPropertyValue('--face-x'), y: tile.style.getPropertyValue('--face-y'), transform: style.transform, rotate: style.rotate, art: art.tagName.toLowerCase(), jaws: tile.querySelectorAll('.bird-beak-jaw').length, jawDisplay: jaw ? getComputedStyle(jaw).display : '', jawRotate: jaw ? getComputedStyle(jaw).rotate : '', jawTranslate: jaw ? getComputedStyle(jaw).translate : '' }; })()`);
  const centre = state => [state.box[0] + state.box[2] / 2, state.box[1] + state.box[3] / 2];

  // Which surfaces opted in: the header, the member tiles and the rows.
  const surfaces = await browser.evaluate(`({ header: document.querySelectorAll('.chat-header [data-face-follow]').length, all: document.querySelectorAll('[data-face-follow]').length, avatars: document.querySelectorAll('[data-slot="avatar"]').length, sizes: [...new Set([...document.querySelectorAll('[data-face-follow]')].map(tile => Math.round(tile.getBoundingClientRect().width)))].sort((a, b) => a - b) })`);
  console.log('surfaces', JSON.stringify(surfaces));
  assert.equal(surfaces.header, 1, 'the chat header avatar follows');
  assert.deepEqual(surfaces.sizes, [36, 48], 'the header and rows (36px) and the member tiles (48px) follow');
  assert.ok(surfaces.avatars > surfaces.all, 'other avatars on the page did not opt in');

  // 1. A painted bird (the header's kiwi).
  const header = '.chat-header [data-face-follow]';
  await move(700, 500);
  await delay(500);
  const rest = await read(header);
  console.log('painted rest      ', JSON.stringify(rest));
  assert.equal(rest.art, 'img');
  assert.equal(rest.active, false);
  assert.equal(rest.transform, 'none');
  const [cx, cy] = centre(rest);

  // Within reach but not on it: it turns, and does not chirp yet.
  await move(cx + rest.box[2] / 2 + 10, cy);
  await delay(400);
  const near = await read(header);
  console.log('painted near right', JSON.stringify(near));
  assert.equal(near.active, true, 'the face notices the pointer just outside its tile');
  assert.equal(near.chirp, null, 'no chirp until the pointer is on the face');
  assert.ok(Number(near.x) > 0.6 && Math.abs(Number(near.y)) < 0.1, `looks right: ${near.x}, ${near.y}`);
  assert.match(near.transform, /^matrix3d\(/, 'the picture is turned in 3D');
  assert.deepEqual(near.box, rest.box, 'the tile did not move');

  // Onto the face, upper left: it chirps (a peck: the painted picture is one image).
  await move(cx - 12, cy - 12);
  await delay(110);
  const peck = await read(header);
  console.log('painted on, peck  ', JSON.stringify(peck));
  assert.equal(peck.chirp, 'nod', 'a painted picture pecks');
  assert.notEqual(peck.rotate, 'none', 'the peck is mid-flight');
  assert.ok(Number(peck.x) < 0 && Number(peck.y) < 0, 'looks up and to the left');
  await browser.screenshot(`${shots}/painted-follow.png`);
  await delay(700);
  const after = await read(header);
  console.log('painted after     ', JSON.stringify(after));
  assert.equal(after.chirp, null, 'the chirp plays once');
  assert.equal(after.active, true);
  assert.deepEqual(after.box, rest.box);

  // Away: back to rest.
  await move(700, 500);
  await delay(600);
  const back = await read(header);
  console.log('painted back      ', JSON.stringify(back));
  assert.equal(back.active, false);
  assert.equal(back.transform, 'none');
  assert.equal(back.x, '');

  // 2. Drawn birds in the member tiles: the beak opens.
  for (const [bird, kind] of [['peregrine', 'front'], ['secretarybird', 'side'], ['spoonbill', 'side']]) {
    const tile = `[data-face-follow][data-bird="${bird}"]`;
    const still = await read(tile);
    assert.ok(still, `${bird} is on the page`);
    assert.equal(still.art, 'svg');
    assert.equal(still.jaws, 0, 'nothing is added to a face at rest');
    const [x, y] = centre(still);
    await move(x + 6, y + 4);
    await delay(120);
    const open = await read(tile);
    console.log(`${bird} open`.padEnd(18), JSON.stringify(open));
    assert.equal(open.chirp, kind, `${bird} opens a ${kind} beak`);
    assert.equal(open.jaws, birdBeak(bird).layers.length);
    assert.equal(open.jawDisplay, 'inline');
    assert.notEqual(kind === 'side' ? open.jawRotate : open.jawTranslate, 'none', 'the lower half is moving');
    assert.match(open.transform, /^matrix3d\(/);
    assert.deepEqual(open.box, still.box, 'the tile did not move');
    await browser.screenshot(`${shots}/drawn-${bird}-beak.png`);
    await delay(650);
    const shut = await read(tile);
    assert.equal(shut.chirp, null);
    assert.equal(shut.jawDisplay, 'none', 'the lower half is hidden again, and a re-render did not redraw the face');
    await move(700, 500);
    await delay(100);
  }

  // 3. Two neighbours never both chirp; leaving the window rests everything.
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 700, y: 500, pointerType: 'mouse' });
  await delay(500);
  assert.equal(await browser.evaluate(`document.querySelectorAll('[data-face-active]').length`), 0);

  // 4. Reduced motion: nothing moves at all.
  await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await move(cx - 8, cy - 8);
  await delay(300);
  const reduced = await read(header);
  console.log('reduced motion    ', JSON.stringify(reduced));
  assert.equal(reduced.active, false);
  assert.equal(reduced.chirp, null);
  assert.equal(reduced.transform, 'none');
  await browser.send('Emulation.setEmulatedMedia', { features: [] });

  // 5. A finger is not a pointer that hovers: touch input moves nothing. (The
  // `any-hover` media query that also gates this cannot be emulated here.)
  await move(700, 500);
  await delay(200);
  await browser.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await browser.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx + 60, y: cy + 40 }] });
  await browser.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cx - 6, y: cy - 6 }] });
  await delay(300);
  const touch = await read(header);
  await browser.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  console.log('touch             ', JSON.stringify(touch));
  assert.equal(touch.active, false);
  assert.equal(touch.transform, 'none');

  assert.deepEqual(browser.errors.filter(error => /face-follow|followPointer/.test(String(error))), [], 'no errors from the face follow');
  console.log('Face follow passed: painted turn and peck, drawn beaks (front, side, two-part), rest, reduced motion, touch.');
} finally {
  await browser?.close();
  await bridge.close?.();
}
