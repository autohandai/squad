#!/usr/bin/env node
// Onboarding answers linked through this computer (ADR-0292): the call to
// autohand.ai carries the signed-in account's credential and the phone's
// install id; a confirmed link is remembered per account; failures read as
// "try again" and never as an account change. The site is a fake fetch.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOnboardingLink, siteOrigin } from '../server/onboarding-link.mjs';
import { handle } from '../server/routes/onboarding-link.route.mjs';

const INSTALL = '3f9c2a7e-1b4d-4c8a-9e2f-7a6b5c4d3e2f';
const dir = await mkdtemp(join(tmpdir(), 'squad-onboarding-link-'));
try {
  assert.equal(siteOrigin(), 'https://autohand.ai');
  assert.equal(siteOrigin('http://127.0.0.1:8792'), 'http://127.0.0.1:8792');
  assert.throws(() => siteOrigin('http://autohand.ai'), /HTTPS/);
  assert.throws(() => siteOrigin('https://autohand.ai/api'), /HTTPS/);

  let account = { token: 'cli-token-ana', actorID: 'user_ana' };
  let clock = Date.parse('2026-11-30T00:00:00Z');
  const calls = [];
  let answer = () => Response.json({ success: true, linked: true });
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return answer(); };
  const service = createOnboardingLink({ identity: () => account, stateDir: dir, fetchImpl, origin: 'https://autohand.ai', now: () => clock });

  // Signed out: nothing is sent.
  const signedOut = createOnboardingLink({ identity: () => { throw new Error('not signed in'); }, stateDir: dir, fetchImpl, origin: 'https://autohand.ai' });
  await assert.rejects(signedOut.link(INSTALL), error => error.status === 403 && error.code === 'onboarding_link_sign_in');
  await assert.rejects(service.link('../../etc'), error => error.status === 400);
  await assert.rejects(service.link(123), error => error.status === 400);
  assert.equal(calls.length, 0);

  // The call: the account's credential, only the install id in the body.
  assert.deepEqual(await service.link(INSTALL), { linked: true, cached: false });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://autohand.ai/api/squad/onboarding/link');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.authorization, 'Bearer cli-token-ana');
  assert.deepEqual(JSON.parse(calls[0].init.body), { installId: INSTALL });
  assert.equal(calls[0].init.redirect, 'error', 'the credential never follows a redirect');

  // Asked again on every connect: remembered, not re-sent.
  assert.deepEqual(await service.link(INSTALL), { linked: true, cached: true });
  assert.equal(calls.length, 1);
  const saved = JSON.parse(await readFile(join(dir, 'onboarding-links.json'), 'utf8'));
  assert.equal(saved.links[INSTALL].actorID, 'user_ana');
  assert.doesNotMatch(JSON.stringify(saved), /cli-token/, 'the credential is never written down');

  // Another account signs in here: link again (the site moves the install).
  account = { token: 'cli-token-ben', actorID: 'user_ben' };
  assert.deepEqual(await service.link(INSTALL), { linked: true, cached: false });
  assert.equal(calls.at(-1).init.headers.authorization, 'Bearer cli-token-ben');

  // Failures: the site down, then a quick retry is held for a minute.
  const other = '9e8d7c6b-1b4d-4c8a-9e2f-7a6b5c4d3e2f';
  answer = () => Response.json({ success: false, error: 'storage_failed' }, { status: 500 });
  await assert.rejects(service.link(other), error => error.status === 503);
  const before = calls.length;
  await assert.rejects(service.link(other), error => error.status === 429, 'a retry within a minute does not reach the site');
  assert.equal(calls.length, before);
  clock += 61_000;
  answer = () => { throw new TypeError('fetch failed'); };
  await assert.rejects(service.link(other), error => error.status === 503 && /can.t be reached/.test(error.message));
  clock += 61_000;
  answer = () => Response.json({ success: false, error: 'sign_in_required' }, { status: 401 });
  await assert.rejects(service.link(other), error => error.status === 403 && error.code === 'onboarding_link_sign_in', 'a refused credential asks for sign-in, never a 401 the window would read as an account change');
  clock += 61_000;
  answer = () => Response.json({ success: true, linked: true });
  assert.deepEqual(await service.link(other), { linked: true, cached: false }, 'and it links once the site takes it');

  // The route: never 401/409 (the window reloads on those).
  const replies = [];
  const ctx = { onboardingLink: { link: async () => { throw Object.assign(new Error('x'), { status: 401 }); } }, readBody: async () => ({ installId: INSTALL }), json: (res, status, body) => replies.push({ status, body }) };
  assert.equal(await handle({ method: 'POST' }, {}, new URL('http://local/api/onboarding/link'), ctx), true);
  assert.equal(replies[0].status, 503);
  assert.equal(await handle({ method: 'GET' }, {}, new URL('http://local/api/onboarding/link'), ctx), false);
  console.log('PASS onboarding link: credential and install id to autohand.ai only, remembered per account, relinked for a new account, retries held a minute, failures never read as an account change.');
} finally {
  await rm(dir, { recursive: true, force: true });
}
