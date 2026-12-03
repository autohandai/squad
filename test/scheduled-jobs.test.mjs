// Schedule math for scheduled jobs (ADR-0326): weekdays, weekly, every N
// hours, DST in the member's zone, and what a tick does after the Mac slept.
// Every case passes its own clock; nothing here reads the real time.
//
//   bun test test/scheduled-jobs.test.mjs

import { describe, expect, test } from "bun:test";

import { catchUp, describeSchedule, nextOccurrence, nextOccurrences, normalizeSchedule } from "../server/routines/schedule.mjs";

const iso = (dates) => dates.map((date) => date.toISOString());
const weekdays8 = (timeZone) => normalizeSchedule({ kind: "weekdays", days: [1, 2, 3, 4, 5], time: "08:00", timeZone });
const daily8 = (timeZone) => normalizeSchedule({ kind: "weekdays", days: [0, 1, 2, 3, 4, 5, 6], time: "08:00", timeZone });
const HOUR = 3_600_000;

describe("weekdays and weekly", () => {
  test("every weekday at 8 in Auckland skips Saturday and Sunday", () => {
    // Fri 4 Dec 2026 09:00 NZDT (UTC+13) → Mon 7, Tue 8, Wed 9 Dec at 08:00 NZDT.
    const after = new Date("2026-12-03T20:00:00Z");
    expect(iso(nextOccurrences(weekdays8("Pacific/Auckland"), after, 3))).toEqual(["2026-12-06T19:00:00.000Z", "2026-12-07T19:00:00.000Z", "2026-12-08T19:00:00.000Z"]);
  });

  test("weekly on one day reads as that day", () => {
    const weekly = normalizeSchedule({ kind: "weekdays", days: [1], time: "9:30", timeZone: "Europe/London" });
    expect(describeSchedule(weekly)).toBe("Every Monday at 09:30");
    expect(describeSchedule(weekdays8("UTC"))).toBe("Weekdays (Mon–Fri) at 08:00");
    expect(describeSchedule(daily8("UTC"))).toBe("Every day at 08:00");
    expect(nextOccurrence(weekly, new Date("2026-12-04T12:00:00Z")).toISOString()).toBe("2026-12-07T09:30:00.000Z");
  });

  test("every 2 hours counts elapsed time, not the wall clock", () => {
    const every2h = normalizeSchedule({ kind: "interval", everyMinutes: 120, startDate: "2026-11-01", startTime: "00:00", timeZone: "America/New_York" });
    expect(describeSchedule(every2h)).toBe("Every 2 hours from 1 Nov 2026 00:00");
    // 1 Nov 2026 is the New York fall-back: 01:00–02:00 happens twice, and
    // the job still runs every 120 real minutes.
    expect(iso(nextOccurrences(every2h, new Date("2026-11-01T04:00:00Z"), 3))).toEqual(["2026-11-01T06:00:00.000Z", "2026-11-01T08:00:00.000Z", "2026-11-01T10:00:00.000Z"]);
  });
});

describe("DST in the member's zone", () => {
  test("08:00 stays 08:00 across the Auckland spring-forward (27 Sep 2026)", () => {
    // NZST is UTC+12 until 02:00 on Sun 27 Sep, NZDT UTC+13 after.
    // From Sat 26 Sep 00:00 NZST: Sat 08:00 NZST, then Sun and Mon 08:00 NZDT.
    expect(iso(nextOccurrences(daily8("Pacific/Auckland"), new Date("2026-09-25T12:00:00Z"), 3))).toEqual(["2026-09-25T20:00:00.000Z", "2026-09-26T19:00:00.000Z", "2026-09-27T19:00:00.000Z"]);
  });

  test("a time inside the spring-forward gap runs once, an hour later", () => {
    const early = normalizeSchedule({ kind: "weekdays", days: [0, 1, 2, 3, 4, 5, 6], time: "02:30", timeZone: "America/New_York" });
    // 8 Mar 2026: 02:30 does not exist in New York; it runs at 03:30 EDT.
    expect(nextOccurrence(early, new Date("2026-03-08T00:00:00Z")).toISOString()).toBe("2026-03-08T07:30:00.000Z");
  });

  test("a time inside the fall-back hour runs once, not twice", () => {
    const early = normalizeSchedule({ kind: "weekdays", days: [0, 1, 2, 3, 4, 5, 6], time: "01:30", timeZone: "America/New_York" });
    expect(iso(nextOccurrences(early, new Date("2026-10-31T12:00:00Z"), 2))).toEqual(["2026-11-01T05:30:00.000Z", "2026-11-02T06:30:00.000Z"]);
  });
});

describe("missed while asleep", () => {
  const zone = "Europe/London";

  test("on time: the tick that lands on 08:00 runs it, not late", () => {
    const plan = catchUp(weekdays8(zone), "2026-12-07T08:00:00Z", new Date("2026-12-07T08:00:20Z"));
    expect(plan.run.toISOString()).toBe("2026-12-07T08:00:00.000Z");
    expect(plan.late).toBe(false);
    expect(plan.missed).toBe(0);
    expect(plan.next.toISOString()).toBe("2026-12-08T08:00:00.000Z");
  });

  test("not yet due: nothing runs and nextAt stays", () => {
    const plan = catchUp(weekdays8(zone), "2026-12-07T08:00:00Z", new Date("2026-12-07T07:59:59Z"));
    expect(plan.run).toBe(null);
    expect(plan.next.toISOString()).toBe("2026-12-07T08:00:00.000Z");
  });

  test("asleep 06:00–09:12: runs once on wake and says it was 72 minutes late", () => {
    const plan = catchUp(weekdays8(zone), "2026-12-07T08:00:00Z", new Date("2026-12-07T09:12:00Z"));
    expect(plan.run.toISOString()).toBe("2026-12-07T08:00:00.000Z");
    expect(plan.late).toBe(true);
    expect(plan.lateMs).toBe(72 * 60_000);
    expect(plan.missed).toBe(0);
    expect(plan.next.toISOString()).toBe("2026-12-08T08:00:00.000Z");
  });

  test("asleep Friday evening to Monday 09:00: the daily job runs once for Monday, Saturday and Sunday are missed", () => {
    // nextAt was Saturday 08:00 when the lid closed on Friday.
    const plan = catchUp(daily8(zone), "2026-12-05T08:00:00Z", new Date("2026-12-07T09:00:00Z"));
    expect(plan.run.toISOString()).toBe("2026-12-07T08:00:00.000Z");
    expect(plan.lateMs).toBe(HOUR);
    expect(plan.missed).toBe(2);
    expect(plan.firstMissed.toISOString()).toBe("2026-12-05T08:00:00.000Z");
    expect(plan.next.toISOString()).toBe("2026-12-08T08:00:00.000Z");
  });

  test("every hour, asleep for 7½ hours: one run for the latest hour, seven missed, never eight runs", () => {
    const hourly = normalizeSchedule({ kind: "interval", everyMinutes: 60, startDate: "2026-12-06", startTime: "00:00", timeZone: zone });
    const plan = catchUp(hourly, "2026-12-07T01:00:00Z", new Date("2026-12-07T08:30:00Z"));
    expect(plan.run.toISOString()).toBe("2026-12-07T08:00:00.000Z");
    expect(plan.missed).toBe(7);
    expect(plan.next.toISOString()).toBe("2026-12-07T09:00:00.000Z");
  });

  test("woken after more than 12 hours past the latest run: nothing runs, it is recorded as missed", () => {
    // Weekly on Monday 08:00; the Mac woke on Monday at 21:00, 13 h late.
    const weekly = normalizeSchedule({ kind: "weekdays", days: [1], time: "08:00", timeZone: zone });
    const plan = catchUp(weekly, "2026-12-07T08:00:00Z", new Date("2026-12-07T21:00:00Z"));
    expect(plan.run).toBe(null);
    expect(plan.missed).toBe(1);
    expect(plan.next.toISOString()).toBe("2026-12-14T08:00:00.000Z");
  });

  test("asleep across the London fall-back: the late run is the wall-clock 08:00 after the change", () => {
    // 25 Oct 2026 01:00 UTC London goes from BST to GMT. Asleep from Sat
    // 24 Oct evening to Sun 25 Oct 08:30 GMT.
    const plan = catchUp(daily8(zone), "2026-10-25T08:00:00Z", new Date("2026-10-25T08:30:00Z"));
    expect(plan.run.toISOString()).toBe("2026-10-25T08:00:00.000Z");
    expect(plan.next.toISOString()).toBe("2026-10-26T08:00:00.000Z");
  });

  test("a once job that slept past its time still runs once within the window", () => {
    const once = normalizeSchedule({ kind: "once", date: "2026-12-07", time: "08:00", timeZone: zone });
    const plan = catchUp(once, "2026-12-07T08:00:00Z", new Date("2026-12-07T10:00:00Z"));
    expect(plan.run.toISOString()).toBe("2026-12-07T08:00:00.000Z");
    expect(plan.next).toBe(null);
  });
});

describe("what the desktop shows (ADR-0326)", () => {
  test("a scheduled reply is labelled, with how late it ran", async () => {
    const { automationReplyLabel } = await import("../src/lib/automation-agenda.js");
    const reply = { source: "automation", routineTitle: "Overnight issues" };
    expect(automationReplyLabel(reply)).toBe("Scheduled · Overnight issues");
    expect(automationReplyLabel({ ...reply, lateMinutes: 70 })).toBe("Scheduled · Overnight issues · ran 1 hr 10 min late");
    expect(automationReplyLabel({ ...reply, lateMinutes: 45 })).toBe("Scheduled · Overnight issues · ran 45 min late");
    expect(automationReplyLabel({ ...reply, lateMinutes: 180 })).toBe("Scheduled · Overnight issues · ran 3 hr late");
    expect(automationReplyLabel({ source: "chat", routineTitle: "Overnight issues", lateMinutes: 70 })).toBe("");
    expect(automationReplyLabel({ source: "automation" })).toBe("");
  });

  test("a quick pick fills the draft the Repeat control edits, and is recognised afterwards", async () => {
    const { ROUTINE_PRESETS, applyRoutinePreset, matchingRoutinePreset } = await import("../src/lib/routines.js");
    const draft = { kind: "once", timeZone: "Pacific/Auckland", title: "Overnight issues" };
    const weekdays = applyRoutinePreset(draft, "weekday-mornings");
    expect(weekdays).toMatchObject({ kind: "weekdays", days: [1, 2, 3, 4, 5], time: "08:00", title: "Overnight issues" });
    for (const preset of ROUTINE_PRESETS) expect(matchingRoutinePreset(applyRoutinePreset(draft, preset.id))).toBe(preset.id);
    // 21:30 UTC on 3 Dec is 10:30 on 4 Dec in Auckland: the interval starts at 11:00 that day.
    const hourly = applyRoutinePreset(draft, "every-2-hours", { now: new Date("2026-12-03T21:30:00Z") });
    expect(hourly).toMatchObject({ kind: "interval", everyMinutes: 120, startDate: "2026-12-04", startTime: "11:00" });
    expect(matchingRoutinePreset({ ...weekdays, time: "08:15" })).toBe("");
    expect(applyRoutinePreset(draft, "nope")).toBe(draft);
  });
});
