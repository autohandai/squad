# ADR-0342 Show the effect of a setting where it is chosen

Accepted 2026-12-14. Updates ADR-0146 and ADR-0271.

## Context

The supplied settings example displayed a line of names and a red
provider warning even while local TODO and FIXME checks remained active.
The skin list used colour strips. They could not show the difference
between a ruled page, a compact workspace and a dotted notebook. Some
descriptions still promised a change of avatar although the face and skin
have separate controls.

## Decision

Use an inline alert with a small icon and neutral text. Combine affected
members by cause. Local-only review is a status, a missing folder needs a
repair and other review failures keep their own explanation. Details
retains the names and diagnostic text.

Render a tiny conversation from each skin’s current palette in the radio
list. Keep Autohand and Grut, add Sketch, and give Blueprint a drafting
grid. Scope textures to conversations and previews. Keep the body type
readable, the identity of the member stable and the layout independent.
Add six Brazilian species to the existing cast, in all three painted styles,
with the same drawn fallback mechanism.

## Evidence and consequences

`check-settings-notices-browser.mjs` recreates a 15-member fallback and
a missing folder. `bun run check:skins:browser` covers nine skins in light
and dark, keyboard selection, narrow windows and saved presets. The bird
picker check reaches the end of the 306-species list. The additional art
costs 36 WebP files across the styles and sizes, plus six SVGs for the
website. `node scripts/export-bird-faces.mjs` exported 306 painted birds
with the additions. The miniature preview is
decorative. It does not try to fit legible message text or simulate the
whole layout. Diagnostics take one more click and remain available beside
the setting.
