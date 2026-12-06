#!/usr/bin/env node
// Scheduled jobs end to end (ADR-0326): a paired phone creates a job for a
// member one minute ahead on a real bridge (isolated state dir, offline
// fixture engine, real clock), the bridge's own scheduler runs it with the
// app closed, and the reply arrives in that member's chat as the phone reads
// it, with a desktop notification. Then the Mac "sleeps" through the next
// occurrence (bridge stopped, the job's time passes) and on wake it runs once,
// late, and says so.
//
//   node scripts/check-scheduled-jobs.mjs

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { startMobileFixture } from './lib/mobile-fixture.mjs';
import { until } from './lib/reliability-browser.mjs';
import { jobTurns, phoneSchedule, scheduleFromPhone } from '../server/mobile/jobs.mjs';
import { announceScheduledJobFinished, onScheduledJobFinished } from '../server/routines/finished-hook.mjs';

let passed = 0;
const pass = (label) => { passed += 1; console.log(`PASS ${label}`); };

// --- Pure: the phone's schedule shape ----------------------------------------
{
  const now = new Date('2026-12-04T10:00:00Z');
  assert.deepEqual(scheduleFromPhone({ repeat: 'weekdays', time: '8:00', timeZone: 'Pacific/Auckland' }, { now }), { kind: 'weekdays', timeZone: 'Pacific/Auckland', time: '08:00', days: [1, 2, 3, 4, 5] });
  assert.deepEqual(scheduleFromPhone({ repeat: 'daily', time: '07:30' }, { fallbackTimeZone: 'Europe/London', now }).days, [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(scheduleFromPhone({ repeat: 'weekly', time: '09:00', days: [1] }, { now }).days, [1]);
  const hours = scheduleFromPhone({ repeat: 'hours', time: '09:00', everyHours: 3, timeZone: 'Europe/London' }, { now });
  assert.equal(hours.kind, 'interval'); assert.equal(hours.everyMinutes, 180); assert.equal(hours.startDate, '2026-12-04');
  assert.throws(() => scheduleFromPhone({ repeat: 'weekly', time: '09:00', days: [] }), /day of the week/);
  assert.throws(() => scheduleFromPhone({ repeat: 'days', time: '09:00' }), /at least one day/);
  assert.throws(() => scheduleFromPhone({ repeat: 'hours', time: '09:00' }), /how many hours/);
  assert.throws(() => scheduleFromPhone({ repeat: 'monthly', time: '09:00' }));
  for (const repeat of ['daily', 'weekdays']) assert.equal(phoneSchedule(scheduleFromPhone({ repeat, time: '08:00' }, { now })).repeat, repeat);
  assert.equal(phoneSchedule({ kind: 'weekdays', days: [1, 3], time: '08:00', timeZone: 'UTC' }).repeat, 'days');
  assert.equal(phoneSchedule({ kind: 'weekdays', days: [5], time: '08:00', timeZone: 'UTC' }).repeat, 'weekly');
  assert.deepEqual(phoneSchedule(hours), { repeat: 'hours', time: '09:00', days: [], everyHours: 3, timeZone: 'Europe/London' });
  assert.equal(phoneSchedule({ kind: 'monthly', day: 1, time: '08:00', timeZone: 'UTC' }).repeat, 'other');
  pass('the phone schedule maps to the bridge schedule and back');

  const routine = { id: 'r1', memberId: 'm', title: 'Overnight', runs: [
    { id: 'a', status: 'completed', reply: 'Two issues.', finishedAt: '2026-12-04T08:01:00Z', scheduledFor: '2026-12-04T08:00:00Z', lateMinutes: 0, trigger: 'schedule' },
    { id: 'b', status: 'skipped', finishedAt: '2026-12-04T09:00:00Z' },
    { id: 'c', status: 'failed', reason: 'The member run failed.', finishedAt: '2026-12-03T08:01:00Z', trigger: 'schedule' },
    { id: 'd', status: 'completed', reply: 'Old.', finishedAt: '2026-11-20T08:01:00Z' },
  ] };
  const turns = jobTurns([routine, { ...routine, id: 'r2', destination: { channelId: 'c1' } }], 'm', { now: Date.parse('2026-12-04T10:00:00Z') });
  assert.deepEqual(turns.map((turn) => [turn.id, turn.status, turn.prompt]), [['job-c', 'error', ''], ['job-a', 'complete', '']], 'failed and finished runs in the last two days, oldest first, none posted to a channel');
  assert.equal(turns[1].job.title, 'Overnight');
  pass('job results become prompt-less chat turns');

  const heard = [];
  const stop = onScheduledJobFinished((job) => { heard.push(job.title); });
  const errors = [];
  onScheduledJobFinished(() => { throw new Error('listener broke'); });
  await announceScheduledJobFinished({ title: 'Overnight' }, { onError: (error) => errors.push(error.message) });
  stop();
  await announceScheduledJobFinished({ title: 'Again' });
  assert.deepEqual(heard, ['Overnight'], 'a listener hears each finished job once, and not after it stops');
  assert.deepEqual(errors, ['listener broke'], 'a failing listener is reported, not thrown');
  pass('the finished-job hook calls listeners and contains their failures');
}

// --- A real bridge -------------------------------------------------------------
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const wall = (date) => new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);

const { bridge, member } = await startMobileFixture({ env: { AUTOHAND_SQUAD_SCHEDULER_TICK_MS: '1000' } });
try {
  assert.equal((await bridge.api('/api/mobile/config', 'PUT', { enabled: true, mode: 'local', endpoint: '', port: 0 })).success, true);
  const offer = JSON.parse(Buffer.from(new URL((await bridge.api('/api/mobile/pair', 'POST', {})).data.link).searchParams.get('data'), 'base64url').toString());
  const deviceID = randomUUID(), key = randomBytes(32), pairKey = Buffer.from(offer.secret, 'base64');
  let endpoint = `http://127.0.0.1:${new URL(offer.endpoint).port}/v1/mobile`;
  const { sealPacket, openPacket } = await import('../server/mobile/protocol.mjs');
  async function request(command, parameters = {}, { pair = false, requestID = randomUUID() } = {}) {
    const secret = pair ? pairKey : key;
    const packet = sealPacket({ issuedAt: Date.now() / 1000, command, parameters }, secret,
      { kind: pair ? 'pair' : 'device', computerID: offer.computerID, peerID: pair ? offer.pairingID : deviceID, requestID }, 'request');
    const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(packet) });
    assert.equal(response.ok, true, `${command}: HTTP ${response.status}`);
    return openPacket(await response.json(), secret, 'response');
  }
  await request('pair.claim', { deviceID, deviceName: 'Scheduled jobs check iPhone', deviceKey: key.toString('base64') }, { pair: true });
  const pending = (await bridge.api('/api/mobile/status')).data.pending;
  assert.equal((await bridge.api('/api/mobile/approve', 'POST', { pairingID: offer.pairingID, code: pending.code })).success, true);

  const snapshot = await request('snapshot');
  assert.ok(snapshot.data.capabilities.includes('jobs'), 'the host offers scheduled jobs');
  pass('a paired phone sees the jobs capability');

  const preview = await request('job.preview', { schedule: { repeat: 'weekdays', time: '08:00', timeZone: 'Europe/London' } });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.equal(preview.data.summary, 'Weekdays (Mon–Fri) at 08:00');
  assert.equal(preview.data.next.length, 3);
  pass(`preview: ${preview.data.summary}, next ${preview.data.next[0]}`);

  // One minute ahead on the real clock, in this Mac's zone. Past :45 the
  // minute after next keeps the scheduler from racing the save.
  const created = new Date();
  const due = new Date(Math.floor(created.getTime() / 60_000) * 60_000 + (created.getSeconds() > 45 ? 120_000 : 60_000));
  const save = await request('job.save', { memberID: member.id, title: 'Overnight issues', instructions: 'Summarise overnight issues.', schedule: { repeat: 'daily', time: wall(due), timeZone: zone } });
  assert.equal(save.ok, true, JSON.stringify(save));
  const job = save.data.job;
  assert.equal(job.schedule.repeat, 'daily');
  assert.equal(job.summary, `Every day at ${wall(due)}`);
  assert.equal(job.nextRunAt, due.toISOString());
  assert.equal(job.needsSquadOpen, false, 'the bridge knows the member, so it runs with the app closed');
  pass(`job.save creates "${job.summary}" (${zone}), next ${job.nextRunAt}`);

  const retried = await request('job.save', { memberID: member.id, title: 'Unknown member check', instructions: 'x', schedule: { repeat: 'daily', time: '08:00' } }, {});
  assert.equal(retried.ok, true);
  await request('job.delete', { memberID: member.id, jobID: retried.data.job.id });
  const missing = await request('job.save', { memberID: 'nobody-here', title: 'x', instructions: 'x', schedule: { repeat: 'daily', time: '08:00' } });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /no longer in this Squad/);
  pass('a job for a member that does not exist is refused');

  const listed = await request('jobs', { memberID: member.id });
  assert.deepEqual(listed.data.jobs.map((item) => item.id), [job.id]);
  assert.equal(listed.data.canEdit, true);

  console.log(`  waiting for ${due.toISOString()} (about ${Math.round((due - Date.now()) / 1000)} s)`);
  const ran = await until(async () => {
    const routine = (await bridge.api(`/api/routines/${job.id}`)).data;
    return routine.runs.find((run) => run.status === 'completed') || false;
  }, 'the job runs and completes', 200_000);
  assert.equal(ran.scheduledFor, due.toISOString());
  assert.equal(ran.trigger, 'schedule');
  assert.equal(ran.dispatch, 'bridge');
  assert.equal(ran.lateMinutes, 0);
  assert.match(ran.reply, /Overnight summary/);
  const startedLateBy = Date.parse(ran.startedAt) - due.getTime();
  assert.ok(startedLateBy >= 0 && startedLateBy < 5000, `started ${startedLateBy} ms after its minute`);
  pass(`the bridge ran it at ${ran.startedAt} (${startedLateBy} ms after ${due.toISOString()}) and it completed`);

  const chat = await request('conversation', { memberID: member.id, jobs: true });
  const result = chat.data.turns.find((turn) => turn.job?.id === job.id);
  assert.ok(result, JSON.stringify(chat.data.turns));
  assert.equal(result.prompt, '');
  assert.match(result.reply, /Overnight summary: 2 new issues/);
  assert.equal(result.job.title, 'Overnight issues');
  const old = await request('conversation', { memberID: member.id });
  assert.equal(old.data.turns.some((turn) => turn.job || !turn.prompt), false, 'a phone that does not ask for jobs sees the chat it always saw');
  const row = await until(async () => {
    const after = await request('snapshot');
    const memberRow = after.data.members.find(item => item.id === member.id);
    return memberRow?.latestJob?.runID === ran.id && memberRow;
  }, 'the paired phone sees the completed job on refresh', 10_000);
  assert.equal(row.latestJob.runID, ran.id);
  assert.equal(row.lastMessageAt, ran.finishedAt, 'the chat moves up in Recent chats');
  pass('the reply is in the member\'s chat on the phone, and the snapshot names the newest result');

  const notices = await until(async () => {
    const items = (await bridge.api('/api/notifications')).data.items;
    return items.find((item) => /Overnight issues/.test(item.title || '')) || false;
  }, 'a desktop notification', 20_000);
  assert.match(notices.body, /Overnight summary/);
  pass(`desktop notification: "${notices.title}" — ${notices.body}`);

  // Pause and resume.
  const paused = await request('job.save', { memberID: member.id, jobID: job.id, enabled: false });
  assert.equal(paused.data.job.enabled, false);
  assert.equal(paused.data.job.nextRunAt, null);
  const resumed = await request('job.save', { memberID: member.id, jobID: job.id, enabled: true });
  assert.equal(resumed.data.job.enabled, true);
  assert.ok(resumed.data.job.nextRunAt);
  pass('pause and resume');

  // Sleep: the bridge stops; the job's next occurrence is 70 minutes in the
  // past when it comes back, as after a lid closed overnight.
  const slept = new Date(Date.now() - 70 * 60_000);
  slept.setSeconds(0, 0);
  const edited = await request('job.save', { memberID: member.id, jobID: job.id, schedule: { repeat: 'daily', time: wall(slept), timeZone: zone } });
  assert.equal(edited.ok, true, JSON.stringify(edited));
  const files = [];
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.name === 'routines.json') files.push(path);
    }
  }
  await walk(bridge.directory);
  assert.equal(files.length, 1, `one routines.json in the isolated state dir: ${files.join(', ')}`);
  // The running bridge has nothing to write for this job until tomorrow, so
  // the file can be set before the restart stops it.
  const saved = JSON.parse(await readFile(files[0], 'utf8'));
  const stored = saved.routines.find((item) => item.id === job.id);
  assert.ok(Date.parse(stored.nextAt) > Date.now(), 'saving the new time moved nextAt to tomorrow');
  stored.nextAt = slept.toISOString();
  await writeFile(files[0], JSON.stringify(saved));
  await bridge.restart();
  const local = await until(async () => (await bridge.api('/api/mobile/status')).data?.routes?.find((route) => route.kind === 'local')?.endpoint || false, 'the phone listener after restart', 30_000);
  endpoint = `http://127.0.0.1:${new URL(local).port}/v1/mobile`;
  const late = await until(async () => {
    const routine = (await bridge.api(`/api/routines/${job.id}`)).data;
    return routine?.runs?.find((run) => run.status === 'completed' && run.lateMinutes > 0) || false;
  }, 'the late run on wake', 60_000);
  assert.ok(late.lateMinutes >= 70 && late.lateMinutes <= 72, `late by ${late.lateMinutes} minutes`);
  assert.equal(late.scheduledFor, slept.toISOString());
  assert.match(late.reply, /This ran late/, 'the member was told it started late');
  const routine = (await bridge.api(`/api/routines/${job.id}`)).data;
  assert.equal(routine.runs.filter((run) => run.lateMinutes > 0).length, 1, 'once, not once per missed occurrence');
  assert.ok(Date.parse(routine.nextAt) > Date.now(), 'the next run is the next real occurrence');
  pass(`after sleeping through ${slept.toISOString()}, it ran once ${late.lateMinutes} minutes late; next ${routine.nextAt}`);

  const lateChat = await request('conversation', { memberID: member.id, jobs: true });
  const lateTurn = lateChat.data.turns.find((turn) => turn.job?.runID === late.id);
  assert.ok(lateTurn, 'the late result is in the chat');
  assert.equal(lateTurn.job.lateMinutes, late.lateMinutes);
  pass(`the phone's turn says it ran ${lateTurn.job.lateMinutes} minutes late`);

  const removed = await request('job.delete', { memberID: member.id, jobID: job.id });
  assert.equal(removed.data.deleted, true);
  assert.equal((await request('jobs', { memberID: member.id })).data.jobs.length, 0);
  pass('delete');
  console.log(`\n${passed} scheduled-job checks passed`);
} finally {
  await bridge.close();
}
