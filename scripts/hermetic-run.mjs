#!/usr/bin/env node
// Runs a whole check inside the guard (ADR-0302): for checks that load Squad's
// own engine code in their own process, where no bridge is started and
// spawnBridge has nothing to wrap.
//   node scripts/hermetic-run.mjs scripts/check-x.mjs [args]
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { GUARD_EXIT, readRefusals, spawnBridge } from './lib/hermetic.mjs';

const [script, ...args] = process.argv.slice(2);
if (!script) { console.error('hermetic-run: name a check'); process.exit(2); }
const directory = await realpath(await mkdtemp(join(tmpdir(), 'squad-hermetic-run-')));
let code = 1;
try {
  const child = await spawnBridge(directory, [resolve(script), ...args], { cwd: process.cwd(), env: {}, probe: false, stdio: 'inherit' });
  code = await new Promise((done) => { child.once('exit', (status, signal) => done(status ?? (signal ? 1 : 0))); child.once('error', () => done(1)); });
  const refused = await readRefusals(directory);
  if (refused.length) { console.error(`HERMETIC GUARD: ${script} tried to run ${refused.map((row) => row.path).join(', ')}`); code = GUARD_EXIT; }
} finally { await rm(directory, { recursive: true, force: true }); }
process.exit(code);
