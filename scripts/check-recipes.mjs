#!/usr/bin/env node
// Saved recipes that connected apps can still list and run (ADR-0369): the
// store saves, updates and removes, and the app itself no longer mentions them.
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRecipeStore } from '../server/recipes/store.mjs';

const prompt = 'Pull yesterday’s signups and post a short summary in #growth';
const dir = await mkdtemp(join(tmpdir(), 'squad-recipes-'));
try {
  const store = createRecipeStore(dir);
  await assert.rejects(store.save({ name: 'x', prompt: 'do the thing please' }), /short name/);
  const saved = await store.save({ name: 'Daily signups summary', prompt: prompt, memberId: 'tatiana', source: 'chief-of-staff', savedBy: 'Chief of Staff', evidence: 'asked 3 times since 14 Nov' });
  assert.equal(saved.source, 'chief-of-staff');
  const again = await store.save({ name: 'Daily signups', prompt: prompt, memberId: 'tatiana', source: 'person' });
  assert.equal(again.id, saved.id, 'saving the same request for the same member updates it');
  assert.equal((await store.list()).length, 1);
  await store.remove(saved.id);
  assert.equal((await store.list()).length, 0);
  await assert.rejects(store.remove(saved.id), /not saved/);
} finally { await rm(dir, { recursive: true, force: true }); }

// Nothing in the app shows, suggests or launches a recipe, and members have no
// tool that would tell the person to look for one.
const root = new URL('../', import.meta.url);
const files = (await readdir(new URL('src/', root), { recursive: true, withFileTypes: true }))
  .filter(entry => entry.isFile() && /\.(jsx?|css)$/.test(entry.name)).map(entry => join(entry.parentPath, entry.name));
assert.ok(files.length > 100, 'the app source was read');
for (const file of files) assert.doesNotMatch(await readFile(file, 'utf8'), /recipes?(?![a-z])|recipe[A-Z]/i, `${file} mentions recipes`);
const { TEAM_TOOL_NAMES } = await import('../server/team/service.mjs');
assert.deepEqual(TEAM_TOOL_NAMES.filter(name => /recipe/i.test(name)), []);

console.log('check-recipes: ok (the store saves, updates and removes; the app and the member tools no longer mention recipes)');
