# ADR-0315: Quick Chat uses the product typeface

Date: 2026-12-02. Status: accepted. Replaces the system-typography part of
[ADR-0182](ADR-0182-native-quick-chat-and-harness-limits.md); source change
only, not yet seen in a browser or the native panel.

## Context

ADR-0182 set Quick Chat in the system font on purpose, to sit with its native
popover material: "an intentional exception to inheriting a skin's font". It
was the only rule in `src/styles.css` that set a system font family, and
`DESIGN.md` repeated the exception. Members' replies therefore changed
typeface between Quick Chat and the main window. The owner asked for the
product's typeface in the iPhone app and, asked about Quick Chat separately,
said yes to Autohand Sans here too. Squad for iPhone moved to it in its own ADR-0032.

## Decision

`[data-testid="mac-quick-chat"]` uses `var(--font-ui)`. Nothing else about the
panel changes: its size, 13px base, material and corners stay. The token, not
the family's name, because `DESIGN.md` says no rule names a family directly.

`check-quick-chat-layout.mjs` had no font assertion. It now asserts, at both
sizes, that the panel's computed family equals the window's and that it is
Autohand Sans in the default skin.

## Consequences

- The token follows the skin. Blueprint sets `--font-ui` to Autohand Mono
  (`src/lib/skins.js`), so in that skin Quick Chat is now monospaced, as the
  main window is. A fixed Autohand Sans would have kept ADR-0182's exception
  in another form.
- Text widths change inside a fixed 420x600 panel, and Blueprint's are much
  wider. Wrapping, the one-line role and status, and the toolbar have not been
  looked at. The layout check covers the default skin only.
- The panel no longer matches the system menus beside it, which ADR-0182 valued.
- Until the bundled font loads, the panel shows the token's fallback
  (`font-display: swap`).
- The computed family says which font was asked for, not that its file loaded.
