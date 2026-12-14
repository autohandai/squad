// A skin owns typography, geometry, density and faces as well as colours.
// Mode always chooses light/dark; only Autohand uses theme presets (ADR-0146).
// How the app is arranged is the separate Layout choice (src/lib/layouts.js,
// ADR-0233), so every skin works in Full and Minified alike.
import { blobForMember } from './blob-avatar.js';
import { birdForMember, birdFromAvatar } from './bird-cast.js';
import { birdFaceSvg } from './bird-faces.js';
import { SKIN_PALETTES } from './skin-palettes.js';

export const DEFAULT_SKIN_ID = 'default';
export const SKIN_VAR_DEFAULTS = {
  radius: '0.5rem',
  'skin-elevation': 'none',
  'skin-elevation-strong': 'none',
  'skin-density': '1',
  'skin-avatar-radius': '0.375rem',
  // A panel's corner answers to the window mask, independently of controls.
  'skin-panel-radius': '0px',
  'font-ui': '"Autohand Sans", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  'skin-heading-font': 'var(--font-ui)',
  'skin-font-stretch': '100%',
};

function skin({ id, vars = {}, ...design }) {
  return { id, ...design, tokens: SKIN_PALETTES[id] || null, vars: { ...SKIN_VAR_DEFAULTS, ...vars } };
}

export const SKINS = [
  skin({ id: 'default', label: 'Autohand',
    description: 'Calm, neutral and direct. Make it yours with theme presets.',
    avatars: 'photo', swatches: ['#0a0a0a', '#fafafa', '#5ed46f', '#27272a'] }),
  skin({ id: 'soft', label: 'Soft',
    description: 'Soft shadows and coral highlights on a misty blue canvas.',
    vars: { radius: '0.625rem', 'skin-avatar-radius': '9999px', 'skin-panel-radius': '8px',
      // At a 4px inset, a broad shadow fills the gap and reads as a bevel.
      'skin-elevation': '0 1px 2px rgba(29, 35, 48, 0.05)',
      'skin-elevation-strong': '0 2px 4px rgba(29, 35, 48, 0.05), 0 18px 48px rgba(29, 35, 48, 0.10)' },
    avatars: 'portrait', swatches: ['#eceef4', '#ef7a5c', '#252b3a', '#1d2330'] }),
  skin({ id: 'grut', label: 'Grut',
    description: 'Cool greys, blue focus rings and rounded controls.',
    vars: { radius: '0.75rem', 'skin-density': '0.95', 'skin-avatar-radius': '9999px' },
    avatars: 'blob', swatches: ['#f7f7f8', '#0d0d0f', '#4d8df0', '#5bc4a4'] }),
  skin({ id: 'sketch', label: 'Sketch',
    description: 'Graphite lines, a dotted notebook and hand-drawn edges.',
    vars: { radius: '0.3rem', 'skin-avatar-radius': '0.375rem',
      'skin-heading-font': '"Bradley Hand", "Segoe Print", "Chalkboard SE", "Autohand Sans", sans-serif',
      'skin-elevation-strong': '2px 3px 0 var(--border)' },
    avatars: 'photo', swatches: ['#fcfaf3', '#353632', '#cc563b', '#202322'] }),
  skin({ id: 'paper', label: 'Paper',
    description: 'Ivory pages, serif headings and fine double rules.',
    vars: { radius: '0.375rem', 'skin-density': '1.02', 'skin-avatar-radius': '0.375rem',
      'skin-heading-font': '"Iowan Old Style", "Palatino Linotype", "Book Antiqua", Georgia, serif' },
    avatars: 'portrait', swatches: ['#faf7ef', '#765137', '#eee5d4', '#201d19'] }),
  skin({ id: 'slate', label: 'Slate',
    description: 'A compact workspace with steel edges and tabular numbers.',
    vars: { radius: '0.25rem', 'skin-density': '0.94', 'skin-avatar-radius': '0.125rem', 'skin-font-stretch': '90%' },
    avatars: 'photo', swatches: ['#f2f5f8', '#355c7d', '#95b9d5', '#101922'] }),
  skin({ id: 'grove', label: 'Grove',
    description: 'Leaf green ink, airy spacing and a forest margin.',
    vars: { radius: '0.5rem', 'skin-density': '1.04', 'skin-avatar-radius': '9999px',
      'skin-elevation-strong': '0 2px 4px rgba(20, 35, 24, 0.06), 0 12px 28px rgba(20, 35, 24, 0.10)' },
    avatars: 'portrait', swatches: ['#f4f6ee', '#426449', '#b1d29f', '#152018'] }),
  skin({ id: 'blueprint', label: 'Blueprint',
    description: 'A fine drafting grid, precision corners and monospaced type.',
    vars: { radius: '0.125rem', 'skin-density': '0.96', 'skin-avatar-radius': '0.125rem',
      'font-ui': '"Autohand Mono", ui-monospace, SFMono-Regular, Menlo, monospace' },
    avatars: 'photo', swatches: ['#f5f8ff', '#2b5cad', '#9fc3ff', '#101c36'] }),
  skin({ id: 'ember', label: 'Ember',
    description: 'Copper details and a warm, spacious writing desk.',
    vars: { radius: '0.375rem', 'skin-density': '1.03', 'skin-avatar-radius': '0.375rem',
      'skin-font-stretch': '95%', 'skin-elevation-strong': '0 2px 4px rgba(40, 20, 12, 0.08), 0 12px 28px rgba(40, 20, 12, 0.12)' },
    avatars: 'clay', swatches: ['#fff7ee', '#a14626', '#f4b183', '#251b18'] }),
];

const BY_ID = new Map(SKINS.map(design => [design.id, design]));
export function skinById(id) { return BY_ID.get(String(id || '')) || BY_ID.get(DEFAULT_SKIN_ID); }
export function isSkinId(id) { return BY_ID.has(String(id || '')); }
export function tokensForSkin(design, surface) { return design?.tokens?.[surface] || null; }

/**
 * A member's face, the same in every skin (ADR-0240). A member whose picture
 * is a cast bird, or who has none, is that bird's drawn face; the skin and
 * theme only change the tile behind it (see AgentAvatar), never the face. A
 * picture the person uploaded or picked is shown as it is, in every skin.
 * `design` is accepted for callers that still pass it.
 */
// eslint-disable-next-line no-unused-vars
export function memberAvatar(member, design) {
  const own = String(member?.avatar || '').trim();
  const cast = birdFromAvatar(own);
  // Any other built-in path is a removed portrait: draw the bird instead.
  if (cast || !own || own.startsWith('/avatars/')) {
    const bird = cast || birdForMember(member);
    return { kind: 'blob', bird, blob: blobForMember(member), svg: birdFaceSvg(bird, { title: member?.name || '' }) };
  }
  return { kind: 'image', src: own, fallbackSrc: '' };
}
