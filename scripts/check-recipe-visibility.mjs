#!/usr/bin/env node
// Which saved recipes a member is shown (ADR-0316, owner decision 2 December):
// its own, and the person's recipes for any member. Another member's recipes,
// and the person's for another member, are hidden; the person's Recipes page
// lists them all. In process: the real team MCP service and recipe store, no
// bridge, no engine.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRecipeStore } from '../server/recipes/store.mjs';
import { createTeamService } from '../server/team/service.mjs';

const directory = await mkdtemp(join(tmpdir(), 'squad-recipe-visibility-'));
try {
  const recipes = createRecipeStore(directory);
  const roster = [{ id: 'noah', name: 'Noah', role: 'Engineer' }, { id: 'eva', name: 'Eva', role: 'QA Engineer' }, { id: 'alex', name: 'Alex', role: 'Chief of Staff' }];
  const team = createTeamService({ stateDir: directory, rootDir: directory, bridgeUrl: 'http://127.0.0.1:1', members: async () => roster, isBusy: async () => false, deliver: async () => ({ reply: '' }), recipes });
  const as = async (memberId) => {
    const session = await team.openWork({ memberId, runId: `turn-${memberId}`, workspace: directory });
    let id = 0;
    return (name, args = {}) => team.dispatch(session.mcpServer.env.AUTOHAND_SQUAD_TEAM_TOKEN, { jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } });
  };
  const noah = await as('noah'), eva = await as('eva'), alex = await as('alex');
  // Saved by members through the tool, and by the person on the Recipes page.
  await noah('squad_save_recipe', { name: 'Weekly release notes', prompt: 'NOAH_OWN write the release notes', evidence: 'The person asked NOAH_EVIDENCE three times' });
  await noah('squad_save_recipe', { name: 'Eva checks the build', prompt: 'NOAH_FOR_EVA run the build checks', member_id: 'eva' });
  await recipes.save({ name: 'Morning summary', prompt: 'PERSON_ANYONE summarise overnight work', source: 'person' });
  await recipes.save({ name: 'Noah triage', prompt: 'PERSON_FOR_NOAH triage new issues', memberId: 'noah', source: 'person' });
  const shown = async (call) => JSON.stringify((await call('squad_list_recipes')).structuredContent?.recipes || []);
  const cases = [
    ['a member sees recipes it saved', noah, 'NOAH_OWN', true],
    ['and recipes saved for it', eva, 'NOAH_FOR_EVA', true],
    ['and the person\'s recipes for anyone', eva, 'PERSON_ANYONE', true],
    ['and the person\'s recipes for it', noah, 'PERSON_FOR_NOAH', true],
    ['another member\'s recipe stays hidden, evidence included', eva, 'NOAH_OWN', false],
    ['so does its evidence', eva, 'NOAH_EVIDENCE', false],
    ['the person\'s recipe for another member stays hidden', eva, 'PERSON_FOR_NOAH', false],
    ['the Chief of Staff sees no other member\'s recipes', alex, 'NOAH_OWN', false],
    ['nor ones saved for another member', alex, 'NOAH_FOR_EVA', false],
  ];
  const failures = [];
  for (const [label, call, text, expected] of cases) {
    const got = (await shown(call)).includes(text);
    console.log(`${got === expected ? 'PASS' : 'FAIL'} ${label}`);
    if (got !== expected) failures.push(label);
  }
  // A save never changes a recipe the member can't see: it saves its own copy.
  const before = await recipes.list();
  await eva('squad_save_recipe', { name: 'Eva release notes', prompt: 'NOAH_OWN write the release notes', evidence: 'EVA_EVIDENCE' });
  await eva('squad_save_recipe', { name: 'Eva triage', prompt: 'PERSON_FOR_NOAH triage new issues', member_id: 'noah', evidence: 'EVA_FOR_NOAH' });
  const after = await recipes.list();
  const kept = (id) => JSON.stringify(after.find((recipe) => recipe.id === id)) === JSON.stringify(before.find((recipe) => recipe.id === id));
  const same = (prompt) => after.filter((recipe) => recipe.prompt.startsWith(prompt));
  for (const [label, ok] of [
    ['a member\'s save leaves another member\'s recipe as it was', before.filter((recipe) => recipe.prompt.startsWith('NOAH_OWN')).every((recipe) => kept(recipe.id))],
    ['and saves its own copy instead', same('NOAH_OWN').length === 2 && same('NOAH_OWN').some((recipe) => recipe.savedById === 'eva')],
    ['the same for the person\'s recipe for another member', before.filter((recipe) => recipe.prompt.startsWith('PERSON_FOR_NOAH')).every((recipe) => kept(recipe.id)) && same('PERSON_FOR_NOAH').length === 2],
    ['the copy is the saver\'s to see (one saved for Noah is also Noah\'s)', (await shown(eva)).includes('EVA_EVIDENCE') && !(await shown(noah)).includes('EVA_EVIDENCE') && (await shown(noah)).includes('EVA_FOR_NOAH')],
  ]) {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`);
    if (!ok) failures.push(label);
  }
  // Saving one it can see still updates it, as before.
  await noah('squad_save_recipe', { name: 'Release notes', prompt: 'NOAH_OWN write the release notes', evidence: 'NOAH_AGAIN' });
  const updated = (await recipes.list()).filter((recipe) => recipe.savedById === 'noah' && recipe.prompt.startsWith('NOAH_OWN'));
  const again = updated.length === 1 && updated[0].evidence === 'NOAH_AGAIN';
  console.log(`${again ? 'PASS' : 'FAIL'} saving a recipe a member can see still updates it`);
  if (!again) failures.push('update');
  const everything = JSON.stringify(await recipes.list());
  assert.ok(['NOAH_OWN', 'NOAH_FOR_EVA', 'PERSON_ANYONE', 'PERSON_FOR_NOAH'].every((text) => everything.includes(text)), 'the person\'s Recipes page still lists every recipe');
  assert.deepEqual(failures, []);
  console.log(`Recipe visibility passed: ${cases.length + 6} cases.`);
} finally { await rm(directory, { recursive: true, force: true }); }
