// The page Squad serves to its own window (ADR-0305). The window holds the
// owner key, so whatever runs there can use it: in an app bundle the page's
// code is read once, when the worker starts and right after the broker checked
// the bundle's seal, and served from memory; a file changed later is not seen.
// The policy keeps injected markup from running as script.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';

// What runs or changes what runs. Images and fonts stay on disk.
const CODE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.webmanifest']);

/** Inline scripts in index.html are named by their hash; nothing else inline runs. */
export function pagePolicy(html) {
  const inline = [...String(html).matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi)]
    .map(([, body]) => `'sha256-${createHash('sha256').update(body).digest('base64')}'`);
  return [
    "default-src 'self'",
    ["script-src 'self'", ...new Set(inline)].join(' '),
    "style-src 'self' 'unsafe-inline'",
    "img-src * data: blob:", "media-src * data: blob:", "font-src 'self' data:",
    // ipc: is how a page calls Squad's app on macOS and Linux, ipc.localhost on Windows.
    "connect-src 'self' data: blob: ipc: http://ipc.localhost",
    "frame-src 'self' blob:", "worker-src 'self' blob:",
    "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; ');
}

/** Every code file under `root`, by its path from there. */
export function loadPageFiles(root) {
  const files = new Map();
  const walk = folder => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && CODE.has(extname(entry.name))) files.set(relative(root, path).split(sep).join('/'), readFileSync(path));
    }
  };
  walk(root);
  return files;
}

/** Is this one of the files that must come from memory? */
export const isPageCode = path => CODE.has(extname(path));

/** Headers beside content-type for a served page file. */
export function pageHeaders(path, html = '') {
  if (extname(path) === '.html') return { 'content-security-policy': pagePolicy(html), 'x-content-type-options': 'nosniff' };
  // An SVG opened as a document is a page of this origin.
  if (extname(path) === '.svg') return { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox", 'x-content-type-options': 'nosniff' };
  return { 'x-content-type-options': 'nosniff' };
}
