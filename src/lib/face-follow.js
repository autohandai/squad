// A bird's face turns toward the pointer and chirps (ADR-0275).
//
// One pointer listener for the whole window serves every face that opted in.
// Each pointer move is folded into one animation frame: every face's box is
// read first, then written, so a row of faces costs one layout. Nothing here
// is React state; the face is steered through two custom properties and two
// attributes on its tile, and src/styles.css does the moving and the easing.
//
//   --face-x, --face-y   where the pointer is from the face's centre, -1 to 1
//   data-face-active     the pointer is on the face or within reach of it
//   data-face-chirp      plays once when the pointer lands on the face itself
//
// The tile never moves: only the picture inside it (the <img> or <svg>) does.

const faces = new Map();
let pointer = null;
let frame = 0;
let listening = false;

const CHIRP_MS = 560;

function quiet() {
  if (typeof window === 'undefined' || !window.matchMedia) return true;
  // No pointer that can hover, or the person asked for less motion.
  return !window.matchMedia('(any-hover: hover)').matches || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// How far outside its tile a face still notices the pointer.
function reach(size) { return Math.min(24, Math.max(12, size * 0.5)); }

const clamp = value => Math.max(-1, Math.min(1, value));

// A drawn beak is one shape. To open it, a copy of that shape is slipped in
// behind as the lower half; it is only displayed while the chirp plays.
function prepareBeak(element, beak) {
  const svg = element.querySelector('svg');
  if (!svg || svg.querySelector('.bird-beak')) return;
  const paths = svg.querySelectorAll('path');
  for (const index of beak.layers) {
    const path = paths[index];
    if (!path) continue;
    const jaw = path.cloneNode(false);
    jaw.setAttribute('class', 'bird-beak-jaw');
    jaw.setAttribute('aria-hidden', 'true');
    path.setAttribute('class', 'bird-beak');
    path.parentNode.insertBefore(jaw, path);
  }
}

function rest(element, state) {
  if (!state.active) return;
  state.active = false;
  state.inside = false;
  element.removeAttribute('data-face-active');
  element.style.removeProperty('--face-x');
  element.style.removeProperty('--face-y');
}

function chirp(element, state) {
  if (state.beak) prepareBeak(element, state.beak);
  element.setAttribute('data-face-chirp', state.beak && element.querySelector('.bird-beak') ? (state.beak.side ? 'side' : 'front') : 'nod');
  clearTimeout(state.timer);
  state.timer = setTimeout(() => element.removeAttribute('data-face-chirp'), CHIRP_MS);
}

function update() {
  frame = 0;
  if (!pointer || quiet()) {
    for (const [element, state] of faces) rest(element, state);
    return;
  }
  const boxes = [];
  for (const [element, state] of faces) boxes.push([element, state, element.getBoundingClientRect()]);
  for (const [element, state, box] of boxes) {
    if (!box.width || !box.height) { rest(element, state); continue; }
    const pad = reach(box.width);
    const dx = pointer.x - (box.left + box.width / 2);
    const dy = pointer.y - (box.top + box.height / 2);
    const rx = box.width / 2 + pad;
    const ry = box.height / 2 + pad;
    if (Math.abs(dx) > rx || Math.abs(dy) > ry) { rest(element, state); continue; }
    const inside = Math.abs(dx) <= box.width / 2 && Math.abs(dy) <= box.height / 2;
    if (!state.active) {
      state.active = true;
      element.setAttribute('data-face-active', '');
    }
    element.style.setProperty('--face-x', clamp(dx / rx).toFixed(3));
    element.style.setProperty('--face-y', clamp(dy / ry).toFixed(3));
    if (inside && !state.inside) chirp(element, state);
    state.inside = inside;
  }
}

function schedule() {
  if (!frame) frame = requestAnimationFrame(update);
}

function onMove(event) {
  if (event.pointerType === 'touch') return;
  pointer = { x: event.clientX, y: event.clientY };
  schedule();
}

function onGone() {
  pointer = null;
  schedule();
}

function listen(on) {
  if (on === listening || typeof window === 'undefined') return;
  listening = on;
  const method = on ? 'addEventListener' : 'removeEventListener';
  window[method]('pointermove', onMove, { passive: true });
  window[method]('blur', onGone);
  document.documentElement[method]('pointerleave', onGone);
  // A list scrolling under a still pointer moves the faces, not the pointer.
  window[method]('scroll', schedule, { passive: true, capture: true });
}

/**
 * Makes the face inside `element` (an avatar tile) follow the pointer.
 * `beak` is `birdBeak(bird)` for a drawn face, or null. Returns the undo.
 */
export function followPointer(element, beak = null) {
  if (!element || typeof window === 'undefined') return () => {};
  const state = { active: false, inside: false, beak, timer: 0 };
  faces.set(element, state);
  listen(true);
  return () => {
    clearTimeout(state.timer);
    rest(element, state);
    element.removeAttribute('data-face-chirp');
    faces.delete(element);
    if (!faces.size) {
      listen(false);
      pointer = null;
    }
  };
}
