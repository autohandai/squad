// Scheduled jobs from the phone (contract 0.16, ADR-0326). A job is a member
// routine (ADR-0110) as the phone sees it: the same records, store and
// scheduler as the desktop Automations, never a second copy.
//
// The phone speaks a small schedule shape that fits a native form:
//
//   { repeat: "daily" | "weekdays" | "weekly" | "days" | "hours",
//     time: "HH:MM",           daily/weekdays/weekly/days: when; hours: from when
//     days: [0..6],            weekly: one day; days: any; 0 = Sunday
//     everyHours: 1..24,       hours only
//     timeZone: "Europe/London" }  optional, the phone's zone when creating
//
// A routine the desktop made with another kind (monthly, yearly, once, cron,
// minutes) reads as `repeat: "other"` with its summary; the phone can pause,
// rename or delete it but changes its schedule only by picking a new one.

import { z } from 'zod';

import { describeSchedule, isValidTimeZone, normalizeSchedule, validateSchedule, wallClockNow } from '../routines/schedule.mjs';

export const REPEATS = ['daily', 'weekdays', 'weekly', 'days', 'hours'];
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const WORK_DAYS = [1, 2, 3, 4, 5];
/** Results the chat shows: the same two days the desktop delivers (automation-agenda.js). */
export const JOB_RESULT_WINDOW_MS = 2 * 24 * 60 * 60 * 1000;
const HISTORY_SHOWN = 10;

const time = z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/, 'Choose a time like 08:00.');
export const phoneScheduleSchema = z.object({
  repeat: z.enum(REPEATS),
  time,
  days: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  everyHours: z.number().int().min(1).max(24).optional(),
  timeZone: z.string().max(80).optional(),
}).strict();

const pad = (value) => String(value).padStart(2, '0');
const hhmm = (value) => { const [h, m] = String(value).split(':').map(Number); return `${pad(h)}:${pad(m)}`; };
const sameDays = (a, b) => a.length === b.length && a.every((day, index) => day === b[index]);

/** The bridge schedule for a phone schedule; throws a sentence the phone shows. */
export function scheduleFromPhone(input, { fallbackTimeZone = 'UTC', now = new Date() } = {}) {
  const phone = phoneScheduleSchema.parse(input);
  const timeZone = isValidTimeZone(phone.timeZone) ? phone.timeZone : fallbackTimeZone;
  const at = hhmm(phone.time);
  const days = [...new Set(phone.days || [])].sort((a, b) => a - b);
  let schedule;
  switch (phone.repeat) {
    case 'daily': schedule = { kind: 'weekdays', days: ALL_DAYS, time: at, timeZone }; break;
    case 'weekdays': schedule = { kind: 'weekdays', days: WORK_DAYS, time: at, timeZone }; break;
    case 'weekly':
      if (days.length !== 1) throw Error('Choose the day of the week it runs.');
      schedule = { kind: 'weekdays', days, time: at, timeZone }; break;
    case 'days':
      if (!days.length) throw Error('Choose at least one day.');
      schedule = { kind: 'weekdays', days, time: at, timeZone }; break;
    case 'hours': {
      if (!phone.everyHours) throw Error('Choose how many hours apart it runs.');
      // Counted from today at the chosen time, in elapsed hours, so a clock
      // change never doubles or drops a run.
      schedule = { kind: 'interval', everyMinutes: phone.everyHours * 60, startDate: wallClockNow(timeZone, now).date, startTime: at, timeZone };
      break;
    }
  }
  const normalized = normalizeSchedule(schedule, { defaultTimeZone: timeZone });
  if (validateSchedule(normalized).length) throw Error('That schedule cannot run. Choose another time or day.');
  return normalized;
}

/** The phone's shape for a bridge schedule. */
export function phoneSchedule(schedule) {
  const timeZone = schedule?.timeZone || 'UTC';
  if (schedule?.kind === 'weekdays' && Array.isArray(schedule.days) && schedule.days.length) {
    const days = [...schedule.days].sort((a, b) => a - b);
    const repeat = sameDays(days, ALL_DAYS) ? 'daily' : sameDays(days, WORK_DAYS) ? 'weekdays' : days.length === 1 ? 'weekly' : 'days';
    return { repeat, time: schedule.time, days, timeZone };
  }
  if (schedule?.kind === 'interval' && schedule.everyMinutes % 60 === 0 && schedule.everyMinutes <= 1440) {
    return { repeat: 'hours', time: schedule.startTime || '00:00', days: [], everyHours: schedule.everyMinutes / 60, timeZone };
  }
  return { repeat: 'other', time: schedule?.time || '', days: [], timeZone };
}

function phoneRun(run) {
  return {
    id: run.id, status: run.status, trigger: run.trigger,
    scheduledFor: run.scheduledFor || '', startedAt: run.startedAt || '', finishedAt: run.finishedAt || '',
    lateMinutes: run.lateMinutes || 0, note: run.reason || '', preview: run.status === 'completed' ? String(run.preview || '').slice(0, 280) : '',
  };
}

/** A routine (publicRoutine shape from the routines route) as the phone lists it. */
export function phoneJob(routine) {
  const offClock = routine.trigger === 'webhook' || routine.trigger === 'email';
  return {
    id: routine.id, memberID: routine.memberId, title: routine.title, instructions: routine.instructions,
    enabled: Boolean(routine.enabled),
    trigger: routine.trigger || 'schedule',
    schedule: offClock ? { repeat: 'other', time: '', days: [], timeZone: routine.schedule?.timeZone || 'UTC' } : phoneSchedule(routine.schedule),
    summary: routine.description || describeSchedule(routine.schedule),
    nextRunAt: routine.enabled && !offClock ? routine.nextAt || routine.next?.[0] || null : null,
    needsSquadOpen: Boolean(routine.needsApp),
    running: Boolean(routine.activeRun),
    history: (routine.runs || []).slice(0, HISTORY_SHOWN).map(phoneRun),
    updatedAt: routine.updatedAt || '',
  };
}

/**
 * Finished job runs for one member as chat turns: no prompt, the reply, and
 * `job` saying which job and whether it ran late. Only runs delivered to the
 * member's own chat (not a channel) and finished in the last two days, as on
 * the desktop. `since` leaves out runs from before a chat was put away.
 */
export function jobTurns(routines, memberId, { now = Date.now(), since = '' } = {}) {
  const cutoff = Math.max(now - JOB_RESULT_WINDOW_MS, Date.parse(since) || 0);
  const turns = [];
  for (const routine of routines) {
    if (routine.memberId !== memberId || routine.destination?.channelId) continue;
    for (const run of routine.runs || []) {
      const at = Date.parse(run.finishedAt || '') || 0;
      if (at < cutoff) continue;
      const done = run.status === 'completed' && String(run.reply || run.preview || '').trim();
      const failed = run.status === 'failed' || run.status === 'stopped';
      if (!done && !failed) continue;
      turns.push({
        id: `job-${run.id}`, prompt: '',
        reply: done ? String(run.reply || run.preview) : '',
        status: done ? 'complete' : 'error',
        error: done ? '' : (run.reason || 'The scheduled job did not finish.'),
        at: run.finishedAt,
        job: { id: routine.id, runID: run.id, title: routine.title, scheduledFor: run.scheduledFor || '', lateMinutes: run.lateMinutes || 0, trigger: run.trigger },
      });
    }
  }
  return turns.sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

/** The newest finished job result per member, for the phone to notice new ones on a snapshot. */
export function latestJobResults(routines, { now = Date.now() } = {}) {
  const latest = new Map();
  for (const routine of routines) {
    if (routine.destination?.channelId) continue;
    for (const turn of jobTurns([routine], routine.memberId, { now })) {
      const current = latest.get(routine.memberId);
      if (!current || String(turn.at) > String(current.at)) latest.set(routine.memberId, { runID: turn.job.runID, jobID: turn.job.id, title: turn.job.title, at: turn.at, status: turn.status, lateMinutes: turn.job.lateMinutes, preview: (turn.reply || turn.error).replace(/\s+/g, ' ').trim().slice(0, 140) });
    }
  }
  return latest;
}
