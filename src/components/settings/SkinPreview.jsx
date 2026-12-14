// A small, mode-aware sample of the actual conversation surface. Keep
// everything decorative so each radio still has one short accessible name.
export function SkinPreview({ design, tokens }) {
  return (
    <span className="skin-sample" data-preview={design.id} aria-hidden="true" style={{
      "--sample-page": tokens.background, "--sample-sidebar": tokens.card,
      "--sample-ink": tokens.foreground, "--sample-rule": tokens.border,
      "--sample-accent": tokens.primary, "--sample-focus": tokens.ring,
      "--sample-corner": design.vars.radius, "--sample-face": design.vars["skin-avatar-radius"],
    }}>
      <span className="skin-sample-nav"><i /><i /><i /></span>
      <span className="skin-sample-page"><i /><i /><i /></span>
    </span>
  );
}
