#!/usr/bin/env node
// The composer's mic with on-device dictation (ADR-0260), rendered against a
// real isolated bridge whose voice helper is a stand-in script (no microphone,
// no model). Proves Dictate → Stop dictation puts the words in the composer.
// Regression: on 20 Nov 2026 the button's cleanup cancelled the recording
// when it switched to "listening", and Stop answered "Dictation is not
// listening." This check fails on that build.
import assert from 'node:assert/strict';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { startBridge, startBrowser, until } from './lib/reliability-browser.mjs';
import { seedOwnedBrowserFixture } from './lib/owned-bridge-fixture.mjs';

// On-device voice is macOS-only by design (server/voice/dictation.mjs; the
// Linux case is covered by check-dictation.mjs), so CI's Linux runner skips.
if (process.platform !== 'darwin') {
  console.log('SKIP dictation browser check: on-device voice is macOS-only.');
  process.exit(0);
}

// Inside the check's folder: the guard runs nothing from outside it (ADR-0302).
let dir;
async function standIn(directory) {
dir = join(directory, 'voice-stand-in');
await mkdir(dir, { recursive: true });
const helper = join(dir, 'squad-voice');
await writeFile(helper, `#!/usr/bin/env node
process.env.VOICE_LOG = ${JSON.stringify(join(dir, 'log.txt'))};
const emit = value => process.stdout.write(JSON.stringify(value) + '\\n');
const command = process.argv[2];
require('fs').appendFileSync(process.env.VOICE_LOG || '/dev/null', 'run ' + command + '\\n');
if (command === 'status') { emit({ modelReady: true, engine: 'autohand-voice' }); process.exit(0); }
if (command === 'listen') {
  emit({ event: 'listening' });
  let sample = 0;
  setInterval(() => emit({ event: 'level', value: ++sample % 2 ? 0.2 : 0.8 }), 50);
  let buffer = '';
  process.stdin.on('data', chunk => {
    buffer += chunk; require('fs').appendFileSync(process.env.VOICE_LOG || '/dev/null', 'stdin ' + chunk);
    if (buffer.includes('cancel')) { emit({ event: 'cancelled' }); process.exit(0); }
    if (buffer.includes('stop')) { emit({ event: 'text', text: 'Summarise the open pull requests.' }); process.exit(0); }
  });
} else { emit({ event: 'error', code: 'usage', message: 'unsupported' }); process.exit(1); }
`);
await chmod(helper, 0o755);
return helper;
}

const bridge = await startBridge({ prepare: async (directory) => ({ AUTOHAND_SQUAD_VOICE_HELPER: await standIn(directory) }) });
let browser;
try {
  const member = { id: 'dictation-eva', name: 'Eva', role: 'Reviewer', status: 'online', workspace: process.cwd(), projects: [{ path: process.cwd() }], harness: { id: 'autohand' } };
  browser = await startBrowser();
  await seedOwnedBrowserFixture(bridge, browser, { members: [member] });
  await browser.navigate(`${bridge.origin}/conversations/new?member=${member.id}`);
  const mic = label => `document.querySelector('button[aria-label="${label}"]')`;
  await until(() => browser.evaluate(`!!${mic('Dictate')}`), 'the mic is offered', 30000);
  // The page asks the bridge whether on-device voice exists; until it has the
  // answer the mic would use the browser's speech service instead.
  const log = () => import('node:fs/promises').then(fs => fs.readFile(join(dir, 'log.txt'), 'utf8')).catch(() => '');
  await until(async () => ((await log()).match(/run status/g) || []).length >= 1, 'the page knows on-device voice is here');
  // The helper can log status before the page has switched away from
  // browser speech. Only start once this button selected the fixture.
  await until(() => browser.evaluate(`${mic('Dictate')}?.dataset.dictationEngine === 'parakeet'`), 'the composer is using on-device voice');
  await browser.evaluate(`${mic('Dictate')}.click()`);
  await until(() => browser.evaluate(`!!${mic('Stop dictation')}`), 'the mic is listening');
  await until(() => browser.evaluate(`new Set([...document.querySelectorAll('[data-testid=voice-waveform] span')].map(n=>n.style.height)).size>=3`), 'the live bars follow the helper levels');
  await until(() => browser.evaluate(`document.querySelector('[data-recording] time')?.textContent === '0:01'`), 'elapsed time is visible');
  assert.equal(await browser.evaluate("document.querySelector('textarea').readOnly"), true, "the recording keeps the draft safe");
  await browser.screenshot('.codex-artifacts/dictation/listening.png');
  await browser.evaluate(`${mic('Cancel dictation')}.click()`);
  await until(async () => (await log()).includes("stdin cancel"), 'cancel reaches only our helper');
  await browser.fill("textarea", "Typed first.");
  await browser.evaluate(`${mic('Dictate')}.click()`);
  await until(() => browser.evaluate(`!!${mic('Stop dictation')}`), 'can start a second recording');
  await browser.evaluate(`${mic('Stop dictation')}.click()`);
  await until(() => browser.evaluate("[...document.querySelectorAll('textarea')].some(area => area.value === 'Typed first. Summarise the open pull requests.')"), 'the words land in the composer', 20000);
  assert.equal(await browser.evaluate("document.body.innerText.includes('Dictation is not listening')"), false, 'no "not listening" error');
  await browser.evaluate(`${mic('Dictate')}.click()`);
  await until(() => browser.evaluate(`!!${mic('Stop dictation')}`), 'another recording can start');
  await browser.navigate(`${bridge.origin}/settings/appearance`);
  await until(async () => (await log()).split("stdin cancel").length === 3, 'leaving the page releases the microphone');
  console.log('PASS dictation: Dictate, then Stop dictation, puts the transcribed words in the composer.');
} finally {
  await browser?.close();
  await bridge.close();
}
