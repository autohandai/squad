// Member routines (ADR-0110): pure browser helpers. No React, no DOM, no
// timers. Schedule arithmetic lives on the bridge
// (server/routines/schedule.mjs); the app sends a schedule and shows what
// the bridge computed, so there is one calendar implementation.
//
// draft shape (the Automations editor's Schedule section)
//   { kind: manual|once|weekdays|interval|monthly|yearly|cron, timeZone, time,
//     date, days, everyMinutes, startDate, startTime, day, month, cron, maxRunMinutes }

import { describeWebhook } from "./webhook-sources.js";

export const ROUTINE_KINDS = [
  { id: "manual", label: "Manual only" },
  { id: "once", label: "Once" },
  { id: "weekdays", label: "Weekdays" },
  { id: "interval", label: "Every N minutes" },
  { id: "monthly", label: "Monthly" },
  { id: "yearly", label: "Yearly" },
  { id: "cron", label: "Custom cron" },
];

export const RUN_LIMIT_OPTIONS = [
  { minutes: 0, label: "No limit" },
  { minutes: 15, label: "15 minutes" },
  { minutes: 30, label: "30 minutes" },
  { minutes: 60, label: "1 hour" },
  { minutes: 120, label: "2 hours" },
  { minutes: 240, label: "4 hours" },
  { minutes: 480, label: "8 hours" },
];

export const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const MONTH_LABELS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function browserTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** "GMT+13" for a zone today, daylight saving included; "" for an unknown one. */
export function timeZoneOffset(timeZone, now = new Date()) {
  try {
    return new Intl.DateTimeFormat("en", { timeZone, timeZoneName: "shortOffset" }).formatToParts(now).find((part) => part.type === "timeZoneName")?.value || "";
  } catch { return ""; }
}

export function timeZoneChoices() {
  try {
    const zones = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
    return zones.includes("UTC") ? zones : ["UTC", ...zones];
  } catch {
    return ["UTC"];
  }
}

function todayIn(timeZone, now = new Date()) {
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now).filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
    return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour === "24" ? "00" : parts.hour}:${parts.minute}` };
  } catch {
    return { date: now.toISOString().slice(0, 10), time: "09:00" };
  }
}

// The first day `time` is still ahead: today before it, tomorrow after. A
// once draft defaulted to today at 09:00 all day, and from 09:00 on the
// bridge refused it as already passed.
function nextDateAt(time, today) {
  if (today.time < time) return today.date;
  const [year, month, day] = today.date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
}

/** An editor draft with every field present, from a saved schedule or nothing. */
export function routineDraft(schedule = null, { timeZone = browserTimeZone(), maxRunMinutes = 0, now = new Date() } = {}) {
  const source = schedule && typeof schedule === "object" ? schedule : {};
  const zone = source.timeZone || timeZone;
  const today = todayIn(zone, now);
  const time = source.time || "09:00";
  return {
    kind: ROUTINE_KINDS.some((kind) => kind.id === source.kind) ? source.kind : "manual",
    timeZone: zone,
    time,
    date: source.date || nextDateAt(time, today),
    days: Array.isArray(source.days) && source.days.length ? source.days : [1, 2, 3, 4, 5],
    everyMinutes: Number(source.everyMinutes) || 60,
    startDate: source.startDate || today.date,
    startTime: source.startTime || today.time,
    day: source.day === "last" ? "last" : Number(source.day) || 1,
    month: Number(source.month) || 1,
    cron: source.cron || "",
    maxRunMinutes: Number(maxRunMinutes) || 0,
  };
}

/**
 * The draft for an automation: its bridge schedule when it has one, else a
 * mapping of the legacy daily/weekdays/weekly fields (which never ran) onto
 * the real kinds so an existing automation keeps its intent.
 */
export function routineDraftFromAutomation(automation, { timeZone = browserTimeZone() } = {}) {
  if (automation?.routine && typeof automation.routine === "object") return routineDraft(automation.routine, { timeZone, maxRunMinutes: automation.routine.maxRunMinutes });
  const frequency = String(automation?.scheduleFrequency || "");
  const time = automation?.scheduleTime || "09:00";
  if (frequency === "daily") return routineDraft({ kind: "weekdays", days: [0, 1, 2, 3, 4, 5, 6], time }, { timeZone });
  if (frequency === "weekdays") return routineDraft({ kind: "weekdays", days: [1, 2, 3, 4, 5], time }, { timeZone });
  if (frequency === "weekly") return routineDraft({ kind: "weekdays", days: [1], time }, { timeZone });
  return routineDraft(null, { timeZone });
}

/**
 * Natural starting points for a schedule (ADR-0326). Picking one fills the
 * same draft the Repeat control edits, so it can still be adjusted.
 */
export const ROUTINE_PRESETS = [
  { id: "weekday-mornings", label: "Weekdays at 8:00", patch: { kind: "weekdays", days: [1, 2, 3, 4, 5], time: "08:00" } },
  { id: "every-morning", label: "Every day at 9:00", patch: { kind: "weekdays", days: [0, 1, 2, 3, 4, 5, 6], time: "09:00" } },
  { id: "monday-weekly", label: "Mondays at 9:00", patch: { kind: "weekdays", days: [1], time: "09:00" } },
  { id: "every-2-hours", label: "Every 2 hours", patch: { kind: "interval", everyMinutes: 120 } },
];

/** The draft with a preset applied; an interval starts at the next whole hour today. */
export function applyRoutinePreset(draft, presetId, { now = new Date() } = {}) {
  const preset = ROUTINE_PRESETS.find((item) => item.id === presetId);
  if (!preset) return draft;
  if (preset.patch.kind !== "interval") return { ...draft, ...preset.patch };
  const today = todayIn(draft.timeZone, now);
  const hour = Math.min(Number(today.time.slice(0, 2)) + 1, 23);
  return { ...draft, ...preset.patch, startDate: today.date, startTime: `${String(hour).padStart(2, "0")}:00` };
}

/** Which preset a draft matches, or "". */
export function matchingRoutinePreset(draft) {
  const days = Array.isArray(draft?.days) ? [...draft.days].sort((a, b) => a - b).join(",") : "";
  const found = ROUTINE_PRESETS.find(({ patch }) => patch.kind === draft?.kind && (patch.kind === "interval" ? Number(draft.everyMinutes) === patch.everyMinutes : patch.time === draft.time && patch.days.join(",") === days));
  return found?.id || "";
}

/** The schedule the bridge stores, from a draft; null for manual. */
export function scheduleFromDraft(draft) {
  if (!draft || draft.kind === "manual") return null;
  const base = { kind: draft.kind, timeZone: draft.timeZone, time: draft.time };
  switch (draft.kind) {
    case "once":
      return { ...base, date: draft.date };
    case "weekdays":
      return { ...base, days: draft.days };
    case "interval":
      return { ...base, everyMinutes: draft.everyMinutes, startDate: draft.startDate, startTime: draft.startTime };
    case "monthly":
      return { ...base, day: draft.day };
    case "yearly":
      return { ...base, month: draft.month, day: draft.day };
    case "cron":
      return { ...base, cron: draft.cron };
    default:
      return null;
  }
}

/**
 * The routine record to send with an automation (title, instructions,
 * workspace, model, trigger, schedule). A webhook automation (ADR-0254) is a
 * bridge routine with no schedule that fires; a "Manual only" schedule has no
 * bridge routine.
 */
export function routinePayloadFromAutomation(automation, draft = automation?.routine) {
  const base = {
    memberId: automation.agentId,
    title: automation.name,
    instructions: automation.prompt || automation.description,
    workspace: automation.workspace || "",
    model: automation.model && automation.model !== "auto" ? automation.model : "",
    enabled: automation.status !== "paused",
    maxRunMinutes: Number(draft?.maxRunMinutes) || 0,
  };
  // An email automation (ADR-0262) keeps its trigger; the bridge keeps its address.
  if (automation?.triggerType === "email") return { ...base, trigger: "email" };
  if (automation?.triggerType === "webhook") {
    const kept = scheduleFromDraft(draft);
    return { ...base, trigger: "webhook", ...(kept ? { schedule: kept } : {}) };
  }
  const schedule = scheduleFromDraft(draft);
  if (!schedule) return null;
  return { ...base, trigger: "schedule", schedule };
}

/**
 * The trigger in words for a row or a draft preview: the bridge's own
 * description when there is a record ("Every day at 09:00"), "When its
 * webhook is called", or the schedule kind without arithmetic.
 */
export function automationTriggerWords(automation) {
  if (automation?.triggerType === "webhook") return describeWebhook(automation.webhook);
  if (automation?.triggerType === "email") return automation?.record?.description || "When an email arrives";
  if (automation?.record?.description) return automation.record.description;
  return scheduleKindLabel(scheduleFromDraft(automation?.routine));
}

/** A curl command that calls a webhook URL with a small JSON body. */
export function webhookCurlExample(url) {
  if (!url) return "";
  return `curl -X POST '${url}' \\\n  -H 'content-type: application/json' \\\n  -d '{"event":"example","detail":"anything your service sends"}'`;
}

/** A short label for a schedule without calendar arithmetic ("Weekdays", "Every 15 minutes"). */
export function scheduleKindLabel(schedule) {
  if (!schedule || !schedule.kind || schedule.kind === "manual") return "Manual only";
  if (schedule.kind === "interval") return `Every ${schedule.everyMinutes} minutes`;
  if (schedule.kind === "cron") return `Custom cron ${schedule.cron || ""}`.trim();
  const kind = ROUTINE_KINDS.find((item) => item.id === schedule.kind)?.label || "Schedule";
  return schedule.time ? `${kind} at ${schedule.time}` : kind;
}

/** "Tue 14 Oct, 09:00" in `timeZone`, for a bridge ISO instant. */
export function formatInZone(value, timeZone, locale = undefined, { year = false } = {}) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  try {
    return new Intl.DateTimeFormat(locale, { timeZone: timeZone || undefined, weekday: "short", day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}), hour: "2-digit", minute: "2-digit" }).format(date);
  } catch {
    return date.toISOString();
  }
}

export const RUN_STATUS_WORDS = {
  queued: "Waiting",
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  stopped: "Stopped",
  skipped: "Skipped",
  missed: "Missed",
  interrupted: "Interrupted",
};

export function runStatusWord(status) {
  return RUN_STATUS_WORDS[status] || String(status || "");
}

/** Tone for a status dot: ok | busy | bad | quiet | warn. */
export function runStatusTone(status) {
  if (status === "completed") return "ok";
  if (status === "running" || status === "queued") return "busy";
  if (status === "failed" || status === "interrupted") return "bad";
  if (status === "stopped" || status === "missed") return "warn";
  return "quiet";
}

/** What the routine row says about its next run. */
export function routineNextLabel(routine, locale = undefined) {
  if (!routine) return "";
  if (!routine.enabled) return "Paused";
  if (routine.activeRun) return routine.activeRun.status === "queued" ? "Waiting for Squad to open" : "Running now";
  // A webhook routine has no next time; say whether its URL can start it (ADR-0254).
  if (routine.trigger === "webhook") return routine.webhook?.active === false ? "URL turned off" : "Waits for its webhook";
  if (routine.trigger === "email") return "Waits for email";
  // "Done" only for a once routine that ran; one saved after its time never did.
  if (!routine.nextAt) return routine.schedule?.kind === "once" ? (routine.lastRun || (routine.runs || []).length ? "Done" : "Its time has passed; it never ran") : "No upcoming run";
  return `Next ${formatInZone(routine.nextAt, routine.schedule?.timeZone, locale)}`;
}

/**
 * The instruction that makes a member keep its own work plan (ADR-0124):
 * add tasks when the person gives it work, mark them done, and answer a
 * sitrep from the plan. Short on purpose; the two examples are the format.
 */
export function taskActionInstruction() {
  return `Keep your own work plan in Squad. Add tasks for work to do now and mark them done when finished. For reminders, later work or repeating work, use the schedule action instead: the scheduler owns its future runs and creates the matching task when it runs. Do not add a duplicate or blocked task for a saved automation. Asked for a sitrep or "what are you working on", answer from "Your work plan" below. Each task action is one line exactly like: SQUAD_ACTION: {"type":"task","op":"add","title":"Send the NZ batch","detail":"20 ICP-matched leads, personalised","due":"2026-10-15"} or SQUAD_ACTION: {"type":"task","op":"done","id":"t_ab12cd","outcome":"18 sent, 2 bounced"}. Ops: add (title, optional detail and due YYYY-MM-DD), done (id or exact title, optional outcome), update (id, then any of title, detail, due, status open|doing|blocked). Up to five actions per reply. Report only the outcome in the saved receipt.`;
}

/**
 * The instruction appended to a member's context so it sets up repeating
 * work from plain English (ADR-0110, extended by ADR-0125): propose a
 * routine when the person describes repeating work or asks for the same
 * thing again, ask one short question when a detail is missing, and repeat
 * the action when the person agrees. Two short examples; the format line
 * appears once so the action is never written twice by accident.
 */
export const REPEAT_WORK_MARKER = "Set up repeating work yourself.";

export function scheduleActionInstruction(timeZone = browserTimeZone()) {
  return `${REPEAT_WORK_MARKER} A request to remind, automate, do work later or repeat authorizes creating a real Automation in this turn. Do not ask for approval again. Use squad_schedule when available, otherwise the action below. Infer the current conversation as the destination, this turn's folder and the person's timezone; ask one short question only when a necessary detail truly cannot be inferred. "Say hi every 2 minutes" means an interval of exactly 2 minutes. For an unsolicited suggestion (such as noticing repeated requests) or an explicit request for a draft, use mode "propose"; those wait for review. For requested work use the default mode "create". To schedule, include one line exactly like: SQUAD_ACTION: {"type":"schedule","title":"Morning report","instructions":"what to do each time and where to report the result","schedule":{"kind":"weekdays","days":[1,2,3,4,5],"time":"09:00"},"timezone":"${timeZone}"}. Kinds: once {"kind":"once","date":"YYYY-MM-DD","time":"HH:MM"}; weekdays {"kind":"weekdays","days":[0-6, 0 is Sunday],"time":"HH:MM"}; interval {"kind":"interval","everyMinutes":1-1440}; monthly {"kind":"monthly","day":1-31 or "last","time":"HH:MM"}; yearly {"kind":"yearly","month":1-12,"day":1-31,"time":"HH:MM"}; cron {"kind":"cron","cron":"minute hour day-of-month month day-of-week"}. Always include an IANA timezone; use ${timeZone} unless the person says otherwise. Squad saves and enables requested work under the member's saved permissions. Report the saved receipt: confirmed means scheduled, proposed means awaiting review. Never invent a confirmation requirement or a blocked task.`;
}

/** "Last run completed Tue 18 Nov, 09:00", or "" before the first run. */
export function routineLastRunLabel(routine, locale = undefined) {
  const run = routine?.lastRun;
  if (!run) return "";
  const at = run.finishedAt || run.startedAt;
  const how = run.trigger === "webhook" ? " via webhook" : run.trigger === "email" ? " by email" : run.trigger === "manual" ? " by hand" : "";
  return `Last run ${runStatusWord(run.status).toLowerCase()}${how}${at ? `, ${formatInZone(at, routine.schedule?.timeZone, locale)}` : ""}`;
}
