#!/usr/bin/env node
// Recipes left Squad (ADR-0369): nothing in the app or the bridge mentions
// them, and neither members nor connected apps have a tool for them.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TEAM_TOOL_NAMES } from '../server/team/service.mjs';

const root = new URL('../', import.meta.url);
const files = [new URL('server.mjs', root).pathname];
for (const folder of ['src/', 'server/']) {
  const entries = await readdir(new URL(folder, root), { recursive: true, withFileTypes: true });
  files.push(...entries.filter(entry => entry.isFile() && /\.(m?jsx?|css)$/.test(entry.name)).map(entry => join(entry.parentPath, entry.name)));
}
assert.ok(files.length > 200, 'the app and bridge source was read');
for (const file of files) assert.doesNotMatch(await readFile(file, 'utf8'), /recipes?(?![a-z])|recipe[A-Z]/i, `${file} mentions recipes`);
assert.deepEqual(TEAM_TOOL_NAMES.filter(name => /recipe/i.test(name)), []);

console.log(`check-recipes: ok (${files.length} files; no screen, route or tool mentions recipes)`);
