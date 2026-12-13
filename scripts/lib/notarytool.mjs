// Apple's notary service, for the final files of a release (ADR-0307). The
// private key is written for one call and removed in the same one; credentials
// reach this only through the environment of the step that notarizes.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { appleSigningConfiguration, redact } from '../prepare-apple-signing.mjs';
import { tool } from './macos-release-policy.mjs';

const STAPLE_DELAYS_MS = [5_000, 15_000, 30_000, 60_000];
const sleep = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));

export async function withNotaryCredentials(env, use) {
  const { mode, team } = appleSigningConfiguration({ ...env, APPLE_CERTIFICATE: 'not-needed', APPLE_CERTIFICATE_PASSWORD: 'not-needed' });
  if (mode === 'apple-id') return use(['--apple-id', env.APPLE_ID, '--password', env.APPLE_PASSWORD, '--team-id', team]);
  const directory = await mkdtemp(join(env.RUNNER_TEMP || tmpdir(), 'squad-notary-'));
  try {
    const key = join(directory, 'AuthKey.p8');
    await writeFile(key, env.APPLE_API_KEY, { mode: 0o600, flag: 'wx' });
    return await use(['--key', key, '--key-id', env.APPLE_API_KEY_ID, '--issuer', env.APPLE_API_ISSUER]);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

const parse = (text) => { try { return JSON.parse(text); } catch { return {}; } };

/** Submit, wait, and throw with Apple's own log unless the answer is Accepted. */
export async function notarize(path, { env = process.env, run = tool, log = console.log } = {}) {
  return withNotaryCredentials(env, async (credentials) => {
    const result = run('/usr/bin/xcrun', ['notarytool', 'submit', path, ...credentials, '--wait', '--timeout', '45m', '--output-format', 'json'], { timeout: 50 * 60_000 });
    const answer = parse(result.stdout);
    if (result.status === 0 && answer.status === 'Accepted' && answer.id) {
      log(`Apple accepted ${basename(path)} (${answer.id}).`);
      return answer.id;
    }
    let detail = redact(result.stderr.trim(), env);
    if (answer.id) {
      const report = run('/usr/bin/xcrun', ['notarytool', 'log', answer.id, ...credentials]);
      detail = `${detail}\n${redact(report.stdout.trim() || report.stderr.trim(), env)}`.trim();
    }
    throw new Error(`Apple did not accept ${basename(path)}: ${answer.status || `notarytool exit ${result.status}`}${answer.id ? ` (${answer.id})` : ''}.\n${detail}`);
  });
}

/** The ticket can take a moment to reach Apple's CDN, so stapling is retried; nothing is resubmitted. */
export async function staple(path, { run = tool, wait = sleep, log = console.log } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    const result = run('/usr/bin/xcrun', ['stapler', 'staple', path]);
    if (result.status === 0) break;
    const detail = `${result.stdout}${result.stderr}`.trim().split('\n').at(-1);
    if (attempt >= STAPLE_DELAYS_MS.length) throw new Error(`The notarization ticket could not be stapled to ${basename(path)}: ${detail}`);
    log(`Stapling ${basename(path)} failed (${detail}); retry ${attempt + 1}/${STAPLE_DELAYS_MS.length}.`);
    await wait(STAPLE_DELAYS_MS[attempt]);
  }
  const check = run('/usr/bin/xcrun', ['stapler', 'validate', path]);
  if (check.status !== 0) throw new Error(`The stapled ticket on ${basename(path)} does not validate.`);
}
