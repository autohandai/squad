# ADR-0275: Bird faces follow the pointer, and what a chirp can honestly be

Status: accepted, 2026-11-23
Amends: ADR-0245 (bird motion leaves the perch, for one hover response),
ADR-0243 (composed faces now name their beak layers)

## Context

The owner, pointing at the chat header avatar, the member tiles at the top of
the sidebar and the avatar in each conversation row: "when i hover the profile
with my mouse here, in their avatars, to follow the mouse with their head
around like is following and open the beak or something." The screenshots
showed the painted 3D birds.

What the art allows, read from the code rather than assumed:

- **Painted pictures are one flattened image.** `paintedAvatarSrc()` returns a
  WebP for all 300 birds in Flat and for 26 birds in 3D and in Clay
  (`INSTALLED_ART`, counted with a one-line node script: flat 300, 3d 26,
  clay 26). There is no beak layer, no eye layer, and the picture carries its
  own background to the edge of the tile.
- **The 26 hand-drawn faces are never on screen as drawings.** Every one of
  them has a painted picture in all three styles (same script: zero hand-drawn
  birds without art in any style), so `{ drawn: true }` is the only way to see
  them. Their layers are not labelled either.
- **Composed faces (274) are the only drawn faces a person meets**, in 3D or
  Clay, where no painting exists yet. The composer knows exactly which layers
  it emitted for the beak and whether the face is front or side on. 271 of the
  274 have a beak (three use `none`).
- **Eyes are not objects.** In a drawn face they are even-odd holes cut into
  the covering paths, showing the tile through (ADR-0240, and ADR-0245's "eyes
  do not move"). In a painted face they are pixels.

`check:skins` pins the SVG of every face in every style by hash, so the
generated markup could not change.

## Decision

**One shared module, opt-in per avatar.** `src/lib/face-follow.js` keeps a
registry of avatar tiles and one `pointermove` listener on the window.
`AgentAvatar` takes `follow` and registers its tile; three surfaces pass it:
the member chat header, the sidebar's member tiles, and its conversation rows
in the conversation (minified) layout, where the avatar is 36px. The 20px rows
of the full layout, pickers, settings, message avatars and stacked group faces
do not: a face too small to read turning is noise.

**How it moves.** Each pointer move is folded into one animation frame that
reads every registered tile's box and then writes, so a list of faces costs
one layout. It writes `--face-x`/`--face-y` (-1 to 1 from the face's centre)
and a `data-face-active` attribute on the tile; `src/styles.css` turns the
picture inside the tile with `perspective() translate() rotateY() rotateX()`
and eases it with a 140ms transition while following and 420ms on the way
back. No React state changes per frame. Only the `<img>` or `<svg>` moves; the
tile, ring and presence dot do not. A painted picture is held at `scale(1.12)`
while it turns, because it fills its tile and would otherwise show the tile's
colour at an edge.

**A small reach.** A face notices the pointer from half its width outside the
tile (12 to 24px). A 36px avatar gives the pointer too little room to read as
"following" otherwise. The chirp waits until the pointer is on the tile
itself, and plays once per visit.

**The chirp, per kind of art.**

- *Composed drawn face*: the beak opens. `composeFace` now returns
  `beak: { layers, side }` beside `layers`; `birdFaceSvg` never reads it, so
  no markup changes. At chirp time the module copies each beak `<path>` in the
  DOM and slips the copy behind the original as the lower half: a side beak's
  halves rotate apart about the base (26° down, 9° up), a front beak's lower
  half drops 60% of its height. Twice, 520ms in all. The copy is
  `display: none` except while the chirp plays.
- *Painted picture, and any face with no beak named*: two quick pecks (the
  whole picture dips 7° then 4°). It is a nod, not a beak. This is what the
  owner sees today on every bird in Flat and on the 26 painted 3D and Clay
  birds, including the ones in the screenshots.

The turn uses `transform`; the peck uses the separate `rotate`/`translate`
properties, so neither overwrites the other.

**When nothing moves.** `prefers-reduced-motion: reduce` (checked in the
module and again in CSS); touch input (`pointerType === 'touch'` is ignored,
and nothing runs without `any-hover: hover`); a window that loses the pointer
or focus returns every face to rest.

### Learnt on the way

The first browser run failed one time in four: a drawn face reported
`data-face-chirp="side"` with no lower beak in the DOM. React 19 assigns
`innerHTML` again whenever the `dangerouslySetInnerHTML` object is a new
object, even when the string is identical, and hovering a member tile
re-renders the sidebar (the tooltip). Every re-render was redrawing every
drawn face, which wiped the copy mid-chirp. `AgentAvatar` now memoises that
object on the markup string. After that the same check, with a stricter
assertion (the copy must still be there, hidden, after the chirp), passed
five runs in five. This also stops every drawn avatar being re-parsed on each
render, which nobody had noticed because the result looked the same.

## Evidence

`bun run check:face-follow:browser` (`scripts/check-face-follow-browser.mjs`,
headless Chrome against a disposable bridge, 3D style, conversation layout,
members kiwi and tui (painted) and peregrine, secretarybird, spoonbill
(composed)):

- 10 of 12 avatars on the page opted in, at 36px and 48px.
- Painted kiwi in the header, pointer 10px right of the tile: active,
  `--face-x 0.778`, computed transform a `matrix3d` with scale 1.12, tile box
  unchanged at `[304, 10, 36, 36]`, no chirp. Pointer onto the face:
  `data-face-chirp="nod"`, computed `rotate: 6.9deg` 110ms in; gone 700ms
  later; transform `none` again 600ms after leaving.
- Drawn faces: peregrine `front`, lower half at `translate: 0 59.9%`;
  secretarybird and spoonbill `side`, lower half at `rotate: 26deg`;
  spoonbill's two beak layers both copied; tile boxes unchanged.
- Reduced motion and touch input: not active, transform `none`.
- `check:skins`: "avatar styles ok (3 styles x 300 birds)", so no face's SVG
  changed.

## Consequences

- Faces in three places respond to the pointer with one listener and no
  per-frame React work.
- **Painted birds do not open their beaks.** That needs art that does not
  exist: a separate lower beak (or an open-beak frame) for each of the 352
  painted pictures (300 Flat, 26 3D, 26 Clay), in each size shipped. None was
  generated here. Until then a painted bird pecks.
- **Eyes do not look at the pointer anywhere.** They turn with the head. On a
  drawn face they are holes in the head's paths, so moving them means
  rewriting those paths every frame and breaking the rule that eyes are never
  objects; on a painted face they are pixels.
- The 26 hand-drawn faces have no beak named. They are only reachable through
  `{ drawn: true }`, which no follow surface uses; if one ever shows, it pecks.
- A drawn beak is one shape, so its "open" is that shape doubled, not a drawn
  mouth. At 36 to 48px under the 3D filter it is a small movement (visible in
  `.codex-artifacts/face-follow/`, but judged from stills, not by a person
  watching it at speed).
- The module reads every registered tile's box on each frame the pointer
  moves, including faces far from it. With a sidebar of a few dozen members
  that is cheap; it was not measured with hundreds, and frame rate was not
  measured at all.
- Not verified: the `any-hover` gate (emulating `any-hover: none` over the DevTools
  protocol had no effect on the page, so touch input was tested instead), WKWebView in the packaged Tauri app (the
  check ran in Chrome; the CSS `rotate`/`translate` properties need Safari
  14.1 or later), and how the effect feels to a person, which only the owner
  can settle.
- `check:quick-chat-theme` fails with "main app ready timed out". It fails the
  same way on an untouched checkout of the commit this work started from, so
  it is not from this change, and was left alone.

## Amendment, 2026-12-01: the opening beak is not reachable

ADR-0271 has since painted all 300 birds in Flat, 3D and Clay (counted from
`INSTALLED_ART` with `paintedAvatarSrc` over `BIRD_IDS`: no bird lacks art in
any style), so every face that follows the pointer is a picture. Painted faces
turn and peck, as above; the opening beak (`beak` in `AgentAvatar`, which needs
an unpainted face) runs on no screen. The code is left as it is until the owner
decides whether to keep or remove it. The evidence above for drawn faces was
true of the art on 23 November. `check-face-follow-browser.mjs` now covers the
painted faces, and its first assertion fails if a bird is ever drawn again.
