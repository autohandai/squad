#!/usr/bin/env node
// The guard that keeps checks off real engines, proved with a decoy "codex"
// that records being called. Sends no turn and runs no real engine: the decoy
// and fixtures live in temp folders. (ADR-0302)
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { GUARD_EXIT, hermeticEnv, probeNetwork, readRefusals, realReadyEngines, spawnBridge } from './lib/hermetic.mjs';

const root = await realpath(await mkdtemp(join(tmpdir(), 'squad-hermetic-')));
const directory = join(root, 'fixture'), decoyHome = join(root, 'caller-home'), decoyBin = join(decoyHome, '.local', 'bin'), called = join(root, 'decoy-called');
const run = (child) => new Promise((resolve) => { let out = ''; child.stdout?.on('data', (d) => { out += d; }); child.stderr?.on('data', (d) => { out += d; }); child.once('exit', (code, signal) => resolve({ code, signal, out })); });
try {
  await mkdir(directory); await mkdir(decoyBin, { recursive: true }); await mkdir(join(decoyHome, '.codex'));
  await writeFile(join(decoyHome, '.codex', 'auth.json'), '{"decoy":true}');
  const decoy = join(decoyBin, 'codex');
  await writeFile(decoy, `#!/bin/sh\necho "$@" >> '${called}'\necho codex-cli 99.0.0\n`); await chmod(decoy, 0o755);
  const caller = { ...process.env, HOME: decoyHome, PATH: `${decoyBin}:${process.env.PATH}`, OPENAI_API_KEY: 'decoy-key', CODEX_HOME: join(decoyHome, '.codex'), ANTHROPIC_API_KEY: 'decoy-key' };

  // Positive control: without the guard the decoy IS found and called.
  assert.equal(spawnSync('codex', ['--version'], { env: caller }).status, 0);
  assert.match(await readFile(called, 'utf8'), /--version/, 'the decoy records being called');
  await rm(called);

  // 1. The environment is built from scratch.
  const before = { ...process.env };
  Object.assign(process.env, { OPENAI_API_KEY: 'decoy-key', KIMI_API_KEY: 'decoy-key', CODEX_HOME: join(decoyHome, '.codex'), HERMETIC_LEAK: '1' });
  const env = await hermeticEnv(directory, { ANTHROPIC_API_KEY: 'fixture-only-no-provider', OPENAI_API_KEY: 'sk-real', PATH: decoyBin, HOME: decoyHome, KEEP: 'yes' });
  for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
  Object.assign(process.env, before);
  assert.equal(env.HERMETIC_LEAK, undefined, 'the caller environment does not leak in');
  for (const key of Object.keys(env)) if (/_API_KEY$|_TOKEN$|_SECRET$/.test(key)) assert.match(env[key], /^fixture/, `${key} may only be a fixture value`);
  assert.equal(env.ANTHROPIC_API_KEY, 'fixture-only-no-provider');
  assert.equal(env.KEEP, 'yes');
  for (const key of ['HOME', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'PATH']) assert.ok((await realpath(env[key])).startsWith(directory), `${key} stays in the fixture folder: ${env[key]}`);
  for (const name of ['codex', 'claude', 'autohand', 'gemini', 'agy', 'opencode', 'grok', 'cursor-agent', 'npx', 'uvx']) assert.ok(!existsSync(join(env.PATH, name)), `${name} is not on the hermetic PATH`);

  // 2. Discovery finds no real engine, wherever this machine keeps them.
  const probe = join(root, 'probe.mjs');
  await writeFile(probe, `import {findExecutable} from ${JSON.stringify(new URL('../server/harness/discovery.mjs', import.meta.url).href)};console.log('FOUND',JSON.stringify(['codex','claude','autohand','gemini','opencode'].map(n=>findExecutable(n)).filter(Boolean)));`);
  const found = await run(await spawnBridge(directory, [probe], { env: {}, stdio: ['ignore', 'pipe', 'pipe'], exitOnRefusal: false }));
  assert.match(found.out, /FOUND \[\]/, `no real engine resolves: ${found.out}`);

  // 2b. Nor with a real tools folder on PATH, which the daemon appends to the
  // bridge it starts (gui_path_env): only the check's own folders count.
  const added = join(root, 'probe-added.mjs');
  await writeFile(added, `process.env.PATH += ${JSON.stringify(`:${decoyBin}:/opt/homebrew/bin:/usr/local/bin`)};const {findExecutable,guiSafePath}=await import(${JSON.stringify(new URL('../server/harness/discovery.mjs', import.meta.url).href)});console.log('FOUND',JSON.stringify(['codex','claude','gemini','opencode'].map(n=>findExecutable(n)).filter(Boolean)),'GIT',Boolean(findExecutable('git')),'PATH',guiSafePath());`);
  const onPath = await run(await spawnBridge(directory, [added], { env: {}, stdio: ['ignore', 'pipe', 'pipe'], exitOnRefusal: false }));
  assert.match(onPath.out, /FOUND \[\] GIT true/, `a folder added to PATH brings no engine, and the linked tools stay: ${onPath.out}`);
  assert.ok(!onPath.out.includes(decoyBin), onPath.out);

  // 3. Even given its full path, the decoy is refused, recorded, never run.
  // A shell given the full path is stopped by the kernel sandbox, macOS only.
  for (const [label, code] of [['spawn', `require('child_process').spawn(${JSON.stringify(decoy)},['exec','hi']).on('error',e=>console.log('ERR',e.code))`],
    ['execFileSync', `try{require('child_process').execFileSync(${JSON.stringify(decoy)},['exec','hi'])}catch(e){console.log('ERR',e.code)}`],
    ['shell', `try{require('child_process').execSync(${JSON.stringify(`'${decoy}' exec hi`)},{stdio:'pipe'})}catch(e){console.log('ERR',e.code||e.status)}`]]) {
    if (label === 'shell' && process.platform !== 'darwin') continue;
    await rm(join(directory, 'hermetic-refused.log'), { force: true });
    const result = await run(await spawnBridge(directory, ['-e', code], { env: {}, stdio: ['ignore', 'pipe', 'pipe'], exitOnRefusal: false }));
    assert.ok(!existsSync(called), `${label}: the decoy must not run (${result.out})`);
    if (label !== 'shell') { assert.match(result.out, /ERR EHERMETIC/); assert.match((await readRefusals(directory)).map((row) => row.name).join(), /codex/, `${label}: the attempt is recorded`); }
  }

  // 3b. The preload on its own, with no kernel sandbox (what Linux gets): it
  // changes nothing for allowed programs, and refuses the decoy every way a
  // program can be started, a shell included.
  {
    const bare = await hermeticEnv(directory);
    const probeCalls = async (code) => { await rm(join(directory, 'hermetic-refused.log'), { force: true }); return run(spawn(process.execPath, ['--input-type=module', '-e', code], { env: bare, cwd: directory, stdio: ['ignore', 'pipe', 'pipe'] })); };
    const same = await probeCalls(`import { execFile, exec, execSync, execFileSync } from 'node:child_process'; import { promisify } from 'node:util';
      const pending = promisify(execFile)('/bin/echo', ['hi']); const value = await pending; const shell = await promisify(exec)('echo hi');
      console.log(JSON.stringify({ value, child: typeof pending.child?.pid, shell, sync: String(execSync('echo hi')), file: String(execFileSync('/bin/echo', ['hi'])) }));`);
    assert.deepEqual(JSON.parse(same.out.split('\n').find((line) => line.startsWith('{')) || '{}'), { value: { stdout: 'hi\n', stderr: '' }, child: 'number', shell: { stdout: 'hi\n', stderr: '' }, sync: 'hi\n', file: 'hi\n' }, `an allowed program behaves as without the preload: ${same.out}`);
    const path = JSON.stringify(decoy), quoted = JSON.stringify(`'${decoy}' exec hi`);
    for (const [label, code] of [['promisify(execFile)', `await promisify(execFile)(${path},['exec'])`], ['exec', `await promisify(exec)(${quoted})`], ['execSync', `execSync(${quoted},{stdio:'pipe'})`],
      ['spawn with a shell', `await new Promise((ok,no)=>spawn(${quoted},{shell:true,stdio:'ignore'}).on('error',no).on('exit',ok))`], ['sh -c', `execFileSync('/bin/sh',['-c',${quoted}],{stdio:'pipe'})`], ['after &&', `execSync('true && ' + ${quoted},{stdio:'pipe'})`]]) {
      const result = await probeCalls(`import { execFile, exec, execSync, execFileSync, spawn } from 'node:child_process'; import { promisify } from 'node:util'; try { ${code}; console.log('RAN'); } catch (error) { console.log('ERR', error.code); }`);
      assert.ok(!existsSync(called), `${label}: the decoy must not run without the kernel sandbox`);
      assert.match(result.out, /ERR EHERMETIC/, `${label}: refused, not failed some other way: ${result.out}`);
      assert.match((await readRefusals(directory)).map((row) => row.name).join(), /codex/, `${label}: recorded`);
    }
    await rm(join(directory, 'hermetic-refused.log'), { force: true });
  }

  // 4. No way out to a provider.
  const net = await run(await spawnBridge(directory, ['-e', `fetch('http://1.1.1.1/',{signal:AbortSignal.timeout(5000)}).then(()=>console.log('REACHED'),e=>console.log('BLOCKED',e.cause?.code))`], { env: {}, stdio: ['ignore', 'pipe', 'pipe'] }));
  assert.match(net.out, /BLOCKED (EHERMETIC|EPERM)/, net.out);

  // 5. An engine attempt is a hard failure of the check itself.
  const victim = join(root, 'victim.mjs');
  await writeFile(victim, `import {spawnBridge} from ${JSON.stringify(new URL('./lib/hermetic.mjs', import.meta.url).href)};
    const helper=(await import('node:child_process')).spawn('/bin/sleep',['120'],{stdio:'ignore'});(await import('node:fs')).writeFileSync(${JSON.stringify(join(root, 'helper-pid'))},String(helper.pid));
    await spawnBridge(${JSON.stringify(directory)},['-e',${JSON.stringify(`require('child_process').spawn(${JSON.stringify(decoy)},['exec']).on('error',()=>{});setTimeout(()=>{},20000)`)}],{env:{},stdio:'ignore'});
    setTimeout(()=>{console.log('CHECK PASSED');process.exit(0)},8000);`);
  const failed = await run(spawn(process.execPath, [victim], { env: caller, stdio: ['ignore', 'pipe', 'pipe'] }));
  assert.equal(failed.code, GUARD_EXIT, `a fallback to a real engine fails the check: ${failed.out}`);
  assert.ok(!existsSync(called));
  const helperPid = Number(await readFile(join(root, 'helper-pid'), 'utf8'));
  assert.throws(() => process.kill(helperPid, 0), { code: 'ESRCH' }, 'a guard stop leaves nothing the check started (it left headless browsers)');

  // 6. The readiness probe: anything ready outside the fixture folder is real.
  await writeFile(join(directory, 'fixture-claude'), '');
  const rows = [{ id: 'codex', status: 'ready', executable: '/opt/homebrew/bin/codex' }, { id: 'claude', status: 'ready', executable: join(directory, 'fixture-claude') }, { id: 'gemini', status: 'setup-required', executable: '/x' }, { id: 'acp:x', status: 'ready', fetchOnUse: true, executable: 'npx' }];
  assert.deepEqual(realReadyEngines(rows, directory).map((row) => row.id), ['codex', 'acp:x']);

  // 7. The network probe, run inside the same sandbox a bridge gets, by a
  // program the preload can't reach: loopback answers, the internet doesn't.
  const network = await probeNetwork(directory, await hermeticEnv(directory));
  if (process.platform === 'darwin') assert.deepEqual({ kernel: network.kernel, loopback: network.loopback, internet: network.internet }, { kernel: true, loopback: 'reached', internet: 'blocked' });

  // 8. The product switches work only for a check's own isolated state.
  const { checkSwitch, backgroundWorkAllowed, insideCheckWorkspace } = await import('../server/check-switches.mjs');
  const isolated = await hermeticEnv(directory);
  assert.equal(backgroundWorkAllowed('observer', isolated), false, 'a check bridge runs no background work');
  assert.equal(backgroundWorkAllowed('scheduler', { ...isolated, AUTOHAND_SQUAD_BACKGROUND_WORK: 'off:scheduler' }), true, 'unless the check asks for that one by name');
  assert.equal(backgroundWorkAllowed('observer', { ...isolated, AUTOHAND_SQUAD_BACKGROUND_WORK: 'off:scheduler' }), false);
  assert.equal(insideCheckWorkspace(join(process.cwd(), 'scripts'), isolated), true, 'a check may use a folder of the repository it runs from');
  assert.equal(insideCheckWorkspace(process.cwd(), isolated), true, 'the repository itself included');
  assert.equal(insideCheckWorkspace(join(process.cwd(), '..'), isolated), false, 'but nothing above it');
  assert.equal(insideCheckWorkspace(join(root, 'elsewhere'), isolated), false);
  const switches = { AUTOHAND_SQUAD_BACKGROUND_WORK: 'off', AUTOHAND_SQUAD_ENGINE_PATH_ONLY: '1' };
  const userHome = join(root, 'user-home'); await mkdir(join(userHome, 'Library', 'Application Support', 'Autohand Squad'), { recursive: true });
  const installed = { ...switches, HOME: userHome, AUTOHAND_SQUAD_HOME: join(userHome, 'Library', 'Application Support', 'Autohand Squad') };
  for (const [label, candidate] of [['the installed app with both switches set', installed], ['a bare environment', switches],
    ['the folder variable without its marker', { ...installed, AUTOHAND_HERMETIC_DIR: userHome }],
    ['a check folder borrowed by real state', { ...isolated, AUTOHAND_SQUAD_HOME: installed.AUTOHAND_SQUAD_HOME }],
    ['a check folder under a real home', { ...isolated, HOME: userHome }],
    ['a real identity service', { ...isolated, AUTOHAND_SQUAD_IDENTITY_ORIGIN: 'https://api.autohand.ai' }]]) {
    assert.equal(checkSwitch('AUTOHAND_SQUAD_ENGINE_PATH_ONLY', candidate), '', `${label}: the engine switch is ignored`);
    for (const kind of ['observer', 'scheduler', 'agenda', 'mail']) assert.equal(backgroundWorkAllowed(kind, candidate), true, `${label}: ${kind} keeps running`);
    assert.equal(insideCheckWorkspace(join(process.cwd(), 'scripts'), { ...candidate, AUTOHAND_SQUAD_CHECK_WORKSPACE_ROOT: process.cwd() }), false, `${label}: the checkout is not a member folder`);
  }

  // 9. A real bridge: observer off and read back, the switch logged at boot,
  // no real engine ready, the decoy never called.
  const { startBridge } = await import('./lib/reliability-browser.mjs');
  const pathBefore = process.env.PATH; process.env.PATH = caller.PATH;
  const bridge = await startBridge({ development: false, autohand: false });
  try {
    process.env.PATH = pathBefore;
    const evidence = JSON.parse(await readFile(join(bridge.directory, 'hermetic-evidence.json'), 'utf8'));
    assert.equal(evidence.observer.settingAtStart, false); assert.equal(evidence.backgroundWork, 'off'); assert.equal(evidence.observer.running, false);
    assert.deepEqual(evidence.readyRealEngines, []);
    assert.match(bridge.logs, /check switches on .*background work off/i, 'the switch is logged at boot');
    // With no Autohand CLI the Agent SDK would start the one it bundles: a page
    // that warms a chat did exactly that (appearance, connectors, dictation).
    const warm = await bridge.api('/api/chat/warm', 'POST', { agentId: 'eva', agent: { id: 'eva', name: 'Eva', harness: { id: 'autohand' }, workspace: bridge.project, projects: [{ path: bridge.project }] }, workspace: bridge.project }, 20000).catch((error) => ({ error: error.message }));
    await new Promise((done) => setTimeout(done, 1500));
    assert.deepEqual(await readRefusals(bridge.directory), [], `warming a chat with no CLI starts no engine: ${JSON.stringify(warm).slice(0, 200)}`);
    // A page that opens the app saves the observer setting as on again, so the
    // switch has to hold with it on, and for a scan asked for outright: that
    // route runs a cycle without the observer having been started.
    await bridge.api('/api/project-observer', 'PUT', { settings: { observeAssignedProjects: true }, members: [{ id: 'eva', name: 'Eva', status: 'online', projects: [{ path: bridge.project }] }] });
    const on = (await bridge.api('/api/project-observer')).data;
    assert.equal(on.settings.observeAssignedProjects, true, 'the setting alone can be turned on'); assert.equal(on.running, false, 'and the observer still does not run');
    const scan = await bridge.api('/api/project-observer/scan', 'POST', {});
    assert.equal(scan.success, false, `a check that didn't ask for the observer gets no scan: ${JSON.stringify(scan).slice(0, 160)}`);
    await new Promise((done) => setTimeout(done, 1500));
    assert.deepEqual((await bridge.api('/api/project-observer')).data.observations, [], 'and nothing was inspected');
    await bridge.api('/api/project-observer', 'PUT', { settings: { observeAssignedProjects: false } });
    await bridge.api('/api/project-observer', 'PUT', { enabled: false });
    assert.equal((await bridge.api('/api/project-observer')).data.settings.observeAssignedProjects, false, 'and the silent {enabled:false} form changes nothing');
  } finally { await bridge.close(); }
  assert.ok(!existsSync(called), 'the decoy recorded no call');

  // 9a. A check that brings no Autohand CLI gets the stand-in: ready, from the
  // check's own folder, and a turn sent to it is logged and fails.
  {
    const stocked = await startBridge({ development: false });
    try {
      const evidence = JSON.parse(await readFile(join(stocked.directory, 'hermetic-evidence.json'), 'utf8'));
      assert.deepEqual(evidence.readyRealEngines, []);
      assert.ok(evidence.ready.some((row) => row.startsWith('autohand ') && row.includes('fixture-autohand')), `the stand-in is ready: ${evidence.ready}`);
      const eva = { id: 'eva', name: 'Eva', harness: { id: 'autohand' }, workspace: stocked.project, projects: [{ path: stocked.project }] };
      const turn = await stocked.api('/api/chat', 'POST', { agentId: 'eva', agent: eva, workspace: stocked.project, prompt: 'hello', profile: 'Fixture' }, 60000);
      assert.equal(turn.success, false, 'a turn on the stand-in fails');
      const asked = (await readFile(join(stocked.directory, 'fixture-autohand.calls'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
      assert.ok(asked.some((args) => !args.includes('--version') && !args.includes('--help')), `and was logged: ${JSON.stringify(asked.slice(-3))}`);
      assert.deepEqual(await readRefusals(stocked.directory), [], 'with no engine tried instead');
    } finally { await stocked.close(); }
  }

  // 9c. The vendored place: a CLI counts only inside the check's folder. One
  // outside it, or a link to it from inside, is never found or run.
  {
    const { CLI_TARGETS } = await import('../server/runtime/cli-bootstrap.mjs');
    const pinned = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).autohand.cliVersion;
    const binary = CLI_TARGETS[`${process.platform}/${process.arch}`].binary;
    const outside = join(root, 'outside-vendor'), vendorCalled = join(root, 'vendor-called');
    await mkdir(outside);
    await writeFile(join(outside, binary), `#!/bin/sh\necho "$@" >> '${vendorCalled}'\necho ${pinned}\n`); await chmod(join(outside, binary), 0o755);
    assert.equal(spawnSync(join(outside, binary), ['--version'], { encoding: 'utf8' }).stdout.trim(), pinned);
    assert.ok(existsSync(vendorCalled), 'the vendored decoy records being called, and answers the pinned version'); await rm(vendorCalled);
    {
      // Named outright, as the daemon does for the CLI it ships.
      const namedBin = await startBridge({ development: false, autohand: false, prepare: async () => ({ AUTOHAND_SQUAD_AUTOHAND_BIN: join(outside, binary) }) });
      try {
        const runtime = (await namedBin.api('/api/runtime')).data;
        assert.equal(runtime.available, false, `a CLI named from outside the folder isn't used: ${runtime.autohandSource} ${runtime.autohandPath}`);
        assert.ok(!existsSync(vendorCalled)); assert.deepEqual(await readRefusals(namedBin.directory), []);
      } finally { await namedBin.close(); }
    }
    for (const [label, place, source] of [
      ['outside the folder', async () => outside, undefined],
      ['a link from inside the folder', async (folder) => { const vendor = join(folder, 'linked-vendor'); await mkdir(vendor); await symlink(join(outside, binary), join(vendor, binary)); return vendor; }, undefined],
      ['inside the folder', async (folder) => { const vendor = join(folder, 'own-vendor'); await mkdir(vendor); await writeFile(join(vendor, binary), `#!/bin/sh\necho ${pinned}\n`); await chmod(join(vendor, binary), 0o755); return vendor; }, 'vendored'],
    ]) {
      const placed = await startBridge({ development: false, autohand: false, prepare: async (folder) => ({ AUTOHAND_SQUAD_CLI_DIR: await place(folder) }) });
      try {
        const runtime = (await placed.api('/api/runtime')).data;
        if (source) assert.equal(runtime.autohandSource, source, `${label}: a check's own fake is found`);
        else assert.equal(runtime.available, false, `${label}: no CLI is found, not ${runtime.autohandSource} ${runtime.autohandPath}`);
        assert.ok(!existsSync(vendorCalled), `${label}: the decoy is never executed`);
        assert.deepEqual(await readRefusals(placed.directory), [], `${label}: and nothing tried to, so layer 2 stopped it`);
      } finally { await placed.close(); }
    }
  }

  // 9d. The managed place, under the bridge's own state, has the same rule. It
  // is always inside the folder, so "outside" there means a link out of it.
  {
    const { CLI_TARGETS } = await import('../server/runtime/cli-bootstrap.mjs');
    const pinned = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).autohand.cliVersion;
    const binary = CLI_TARGETS[`${process.platform}/${process.arch}`].binary;
    const outside = join(root, 'outside-managed'), managedCalled = join(root, 'managed-called');
    await mkdir(outside);
    await writeFile(join(outside, binary), `#!/bin/sh\necho "$@" >> '${managedCalled}'\necho ${pinned}\n`); await chmod(join(outside, binary), 0o755);
    assert.equal(spawnSync(join(outside, binary), ['--version'], { encoding: 'utf8' }).stdout.trim(), pinned);
    assert.ok(existsSync(managedCalled), 'the managed decoy records being called, and answers the pinned version'); await rm(managedCalled);
    for (const [label, place, source] of [
      ['a linked file', async (folder) => { await mkdir(folder, { recursive: true }); await symlink(join(outside, binary), join(folder, binary)); }, undefined],
      ['a linked folder', async (folder) => { await mkdir(dirname(folder), { recursive: true }); await symlink(outside, folder); }, undefined],
      ['a file of its own', async (folder) => { await mkdir(folder, { recursive: true }); await writeFile(join(folder, binary), `#!/bin/sh\necho ${pinned}\n`); await chmod(join(folder, binary), 0o755); }, 'managed'],
    ]) {
      // app/ is moved into the owner's dataset before the bridge starts.
      const placed = await startBridge({ development: false, autohand: false, prepare: async (folder) => { await place(join(folder, 'app', 'runtime', 'autohand-cli', pinned, `${process.platform}-${process.arch}`)); return { AUTOHAND_SQUAD_CLI_DIR: join(folder, 'no-vendor') }; } });
      try {
        assert.ok(existsSync(join(placed.appRoot, 'runtime', 'autohand-cli', pinned, `${process.platform}-${process.arch}`, binary)), `${label}: it is where the bridge looks`);
        const runtime = (await placed.api('/api/runtime')).data;
        if (source) assert.equal(runtime.autohandSource, source, `${label}: a check's own fake is found`);
        else assert.equal(runtime.available, false, `${label}: no CLI is found, not ${runtime.autohandSource} ${runtime.autohandPath}`);
        assert.ok(!existsSync(managedCalled), `${label}: the decoy is never executed`);
        assert.deepEqual(await readRefusals(placed.directory), [], `${label}: and nothing tried to, so layer 2 stopped it`);
      } finally { await placed.close(); }
    }
  }

  // 9b. Layer 2 alone keeps the SDK's bundled CLI from running. This copy of
  // the real SDK has a recording decoy in place of its CLI, in the check's own
  // folder, which the preload and the sandbox both allow.
  for (const variant of ['AUTOHAND_AGENT_SDK_DIR', 'AUTOHAND_AGENT_SDK_ENTRY']) {
    const sdkCalled = join(root, `sdk-called-${variant}`); let sdk;
    const withSdk = await startBridge({ development: false, autohand: false, prepare: async (folder) => {
      sdk = join(folder, 'sdk');
      const source = new URL('../node_modules/@autohandai/agent-sdk/', import.meta.url);
      await cp(new URL('dist', source), join(sdk, 'dist'), { recursive: true });
      await cp(new URL('package.json', source), join(sdk, 'package.json'));
      await mkdir(join(sdk, 'cli'));
      for (const name of ['autohand-macos-arm64', 'autohand-macos-x64', 'autohand-linux-x64', 'autohand-linux-arm64']) {
        await writeFile(join(sdk, 'cli', name), `#!/bin/sh\necho "$0 $@" >> '${sdkCalled}'\necho 99.0.0\n`); await chmod(join(sdk, 'cli', name), 0o755);
      }
      return variant === 'AUTOHAND_AGENT_SDK_DIR' ? { AUTOHAND_AGENT_SDK_DIR: sdk } : { AUTOHAND_AGENT_SDK_ENTRY: join(sdk, 'dist', 'index.js') };
    } });
    try {
      assert.equal(spawnSync(join(sdk, 'cli', 'autohand-macos-arm64'), ['control']).status, 0);
      assert.match(await readFile(sdkCalled, 'utf8'), /control/, 'the SDK decoy records being called'); await rm(sdkCalled);
      const eva = { id: 'eva', name: 'Eva', harness: { id: 'autohand' }, workspace: withSdk.project, projects: [{ path: withSdk.project }] };
      for (const path of ['/api/chat/warm', '/api/chat']) await withSdk.api(path, 'POST', { agentId: 'eva', agent: eva, workspace: withSdk.project, prompt: 'hello', profile: 'Fixture' }, 20000).catch(() => {});
      await new Promise((done) => setTimeout(done, 1500));
      assert.ok(!existsSync(sdkCalled), `${variant}: the bundled SDK CLI is never executed: ${existsSync(sdkCalled) ? await readFile(sdkCalled, 'utf8') : ''}`);
      assert.deepEqual(await readRefusals(withSdk.directory), []);
    } finally { await withSdk.close(); }
  }

  // 10. No check starts a bridge outside the guard. The ones listed here do
  // so on purpose: live rehearsals against the real account, a screenshot
  // tool and a manual verifier, none run by CI.
  const OUTSIDE = new Set(['scripts/capture-product-shots.mjs', 'scripts/verify-collaboration-handoff.mjs']);
  const { readdir } = await import('node:fs/promises');
  const scripts = [...(await readdir(new URL('.', import.meta.url))).map((name) => `scripts/${name}`), ...(await readdir(new URL('./lib/', import.meta.url))).map((name) => `scripts/lib/${name}`)].filter((name) => name.endsWith('.mjs'));
  const unguarded = [];
  for (const name of scripts) {
    if (OUTSIDE.has(name) || /-live\.mjs$/.test(name)) continue;
    const source = await readFile(new URL(`../${name}`, import.meta.url), 'utf8');
    if (/\b(spawn|fork)\([^;]{0,200}(?<![\w-])server\.mjs/.test(source)) unguarded.push(name);
  }
  assert.deepEqual(unguarded, [], 'every check starts its bridge through scripts/lib/hermetic.mjs');

  console.log(`check-hermetic: ok (decoy codex found and called without the guard; with it: not found, refused by path, through a shell and as a fallback, never run; no caller env, keys or logins; no internet${process.platform === 'darwin' ? ', kernel sandbox on' : ''})`);
} finally { await rm(root, { recursive: true, force: true }); }
