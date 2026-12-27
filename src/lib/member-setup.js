// A member's first conversation (ADR-0365): it says what it can't do yet and
// asks for it, one thing at a time, in its own voice. Every question comes
// from the member's saved state, so nothing is asked that is already there,
// and nothing is asked twice.
//
// Pure: scripts/check-member-setup.mjs imports it from Node.

import { connectorApp } from "./connector-intent.js";
import { permissionsAtLevel, toolsHeldBack } from "./permission-policy.js";

/** Tools off only because of how the member was made, whatever its level. */
export function setUpOnlyToAnswer(permissions) {
  const rules = permissions?.builtInPolicies;
  return rules?.read_file === "block" || rules?.run_command === "block" ? toolsHeldBack({ ...permissions, permissionMode: "interactive" }) : 0;
}

// The app a job usually lives in. Only plain cases: a wrong guess costs the
// first impression, and the chat offers an app again when a request needs it.
const JOBS = [
  ["gmail", /\b(?:prospect\w*|outreach|outbound|sales|gtm|go-to-market|advoca\w+|customer (?:support|success)|recruit\w*|inbox|e-?mails?)\b/i],
  ["google-calendar", /\b(?:chief of staff|executive assistant|personal assistant|scheduler|calendar)\b/i],
  ["linear", /\b(?:product manager|project manager|program manager|scrum)\b/i],
  ["figma", /\b(?:product designer|ui designer|ux designer|designer)\b/i],
  ["stripe", /\b(?:billing|bookkeep\w*|accountant|finance)\b/i],
  ["posthog", /\b(?:data analyst|product analyst|growth analyst)\b/i],
  ["github", /\b(?:engineer|developer|refactor\w*|code review\w*|release manager|devops|sre)\b/i],
];

/** The one app this member's role points at, or null. */
export function appForRole(agent) {
  const role = String(agent?.role || "");
  const found = JOBS.find(([, words]) => words.test(role));
  return found ? connectorApp(found[0]) : null;
}

const folderName = (path) => String(path || "").split(/[\\/]/).filter(Boolean).pop() || "";

/**
 * What the member still has to ask, in order. `answers` is what the person
 * already said ({ access, folder, app }); `gap` is what stands between it and
 * its app (connectorGap), or null while that isn't known. `needsFolder`: it
 * has none, and Squad sends nothing to a member without one. `fresh`: nobody
 * has worked with it yet; a member you know doesn't open with a pitch.
 */
export function setupQuestions(agent, { answers = {}, gap = null, needsFolder = false, fresh = true } = {}) {
  const questions = [];
  if (!answers.access && setUpOnlyToAnswer(agent?.permissions)) questions.push("access");
  if (needsFolder) questions.push("folder");
  // Without tools an app would be no use to it.
  if (fresh && answers.access !== "answer" && !answers.app && ["connect", "allow"].includes(gap) && appForRole(agent)) questions.push("app");
  return questions;
}

/** What the member says for a question. */
export function setupAsks(question, agent) {
  if (question === "access") return `Before we start: I can only talk right now. ${setUpOnlyToAnswer(agent?.permissions)} of my tools are off, including reading files and running commands. How should I work?`;
  if (question === "folder") return "Which folder should I work in?";
  const app = appForRole(agent);
  return app ? `I'd be more use if I could ${app.what}. Shall we connect ${app.name}?` : "";
}

const LEVEL = {
  interactive: ["Work, but ask me first", "Good. My tools are on, and I'll check with you before anything risky."],
  unrestricted: ["Act on your own", "Good. My tools are on, and I'll come back with finished work."],
  answer: ["Just answer questions", "Then I'll stick to answers. The shield at the top changes that whenever you like."],
};

/**
 * The exchange so far: [question, the person's answer, what came of it].
 * `asked` keeps each question as it was put; the tool count it named is 0 by
 * the time it is answered. `folder` is the folder's profile, read after the
 * answer: what the member says it found is really there.
 */
export function setupAnswers(agent, answers = {}, { folder = null, asked = {} } = {}) {
  const lines = [];
  const say = (question, you, reply) => lines.push([asked[question] || "", you, reply]);
  const summary = folder?.path === agent?.workspace && folder?.summary ? folder.summary.replace(/^[A-Z](?=[a-z ])/, (letter) => letter.toLowerCase()).replace(/\.$/, "") : "";
  const about = summary ? `I had a look at ${folder.name || folderName(folder.path)}: ${summary}.` : "";
  if (LEVEL[answers.access]) say("access", ...LEVEL[answers.access]);
  if (answers.folder) say("folder", folderName(answers.folder), about || `I'll work in ${folderName(answers.folder)}.`);
  else if (about && answers.access && answers.access !== "answer") lines.at(-1)[2] += ` ${about}`;
  const app = appForRole(agent);
  if (app && answers.app === "connected") say("app", `Use ${app.name}`, `${app.name} works. I can ${app.what} now.`);
  if (app && answers.app === "no") say("app", "Not now", `OK. Ask me for something in ${app.name} and I'll bring it up then.`);
  return lines;
}

/** The change that gives a member its tools at the level the person chose. */
export function accessChange(agent, mode) {
  return { launch: { ...agent.launch, policy: mode === "unrestricted" ? "yes" : "ask" }, permissions: permissionsAtLevel(agent.permissions, mode) };
}

/** True while a member nobody has talked to yet can only talk: the chat list says so. */
export function wantsSetUp(agent, messages, storage) {
  return !(messages || []).some((message) => message?.role === "user") && setUpOnlyToAnswer(agent?.permissions) > 0 && !savedAnswers(storage, agent.id).access;
}

const KEY = "autohand-squad.member-setup";
const read = (storage) => { try { return JSON.parse(storage.getItem(KEY) || "{}") || {}; } catch { return {}; } };
export const savedAnswers = (storage, memberId) => read(storage)[memberId] || {};
export function saveAnswers(storage, memberId, answers) {
  try { storage.setItem(KEY, JSON.stringify({ ...read(storage), [memberId]: answers })); } catch { /* asked again next time */ }
}
