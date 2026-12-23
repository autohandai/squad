// GitHub and Slack as webhook sources (ADR-0349). Pure: is this call really
// from the service, is it an event the automation listens to, and what should
// the member be told. The signature is always checked here, on the person's
// computer, over the exact bytes that arrived; the signing secret goes nowhere.
import { createHmac, timingSafeEqual } from "node:crypto";
import { webhookSource } from "../../src/lib/webhook-sources.js";

export const SLACK_MAX_AGE_MS = 5 * 60_000;
const TEXT_CHARS = 4000;

const hmac = (secret, text) => createHmac("sha256", secret).update(text, "utf8").digest("hex");
function same(expected, presented) {
  const left = Buffer.from(expected), right = Buffer.from(String(presented || ""));
  return left.length === right.length && timingSafeEqual(left, right);
}

/** `receivedAt` (ms) is when the call reached Squad, which may be long before this computer woke. */
export function signatureValid({ source, secret, headers = {}, raw = "", receivedAt = Date.now() }) {
  if (!secret) return false;
  if (source === "github") return same(`sha256=${hmac(secret, raw)}`, headers["x-hub-signature-256"]);
  if (source !== "slack") return false;
  const stamp = String(headers["x-slack-request-timestamp"] || "");
  if (!/^\d{1,12}$/.test(stamp) || Math.abs(receivedAt - Number(stamp) * 1000) > SLACK_MAX_AGE_MS) return false;
  return same(`v0=${hmac(secret, `v0:${stamp}:${raw}`)}`, headers["x-slack-signature"]);
}

/** The body as an object. GitHub can also send it as a form's `payload` field. Throws when it is neither. */
export function parseSourceBody(raw, headers = {}) {
  const form = /^application\/x-www-form-urlencoded\b/i.test(String(headers["content-type"] || ""));
  const value = JSON.parse(form ? new URLSearchParams(raw).get("payload") || "" : raw.replace(/^\ufeff/, ""));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("not an object");
  return value;
}

const cut = (value, limit = TEXT_CHARS) => { const text = typeof value === "string" ? value : ""; return text.length > limit ? `${text.slice(0, limit)}…` : text; };
const compact = (value) => Object.fromEntries(Object.entries(value).filter(([, item]) => item !== "" && item !== undefined && item !== null && !(Array.isArray(item) && !item.length)));

function github(body, headers) {
  const kind = String(headers["x-github-event"] || ""), action = String(body.action || "");
  const base = { repository: body.repository?.full_name, by: body.sender?.login };
  const key = headers["x-github-delivery"] ? `github:${headers["x-github-delivery"]}` : "";
  const found = (event, details) => ({ event, key, details: compact({ event, ...base, ...details }) });
  if (kind === "issues" && action === "opened") return found("issues.opened", { number: body.issue?.number, title: cut(body.issue?.title, 300), url: body.issue?.html_url, labels: (body.issue?.labels || []).map((label) => label?.name).filter(Boolean).slice(0, 20), text: cut(body.issue?.body) });
  if (kind === "pull_request" && ["opened", "review_requested"].includes(action)) {
    const pull = body.pull_request || {};
    return found(`pull_request.${action}`, { number: pull.number, title: cut(pull.title, 300), url: pull.html_url, draft: pull.draft || undefined, from: pull.head?.ref, into: pull.base?.ref, reviewer: body.requested_reviewer?.login || body.requested_team?.name, changed_files: pull.changed_files, text: cut(pull.body) });
  }
  // A comment by an app is skipped: a bot that answers each comment would never stop.
  if (kind === "issue_comment" && action === "created" && body.sender?.type !== "Bot") return found("issue_comment.created", { number: body.issue?.number, title: cut(body.issue?.title, 300), url: body.comment?.html_url, on: body.issue?.pull_request ? "pull request" : "issue", text: cut(body.comment?.body) });
  if (kind === "push" && !body.deleted && body.commits?.length) return found("push", { ref: String(body.ref || "").replace(/^refs\/(heads|tags)\//, ""), url: body.compare, count: body.commits.length, commits: body.commits.slice(-20).map((commit) => `${String(commit?.id || "").slice(0, 8)} ${cut(String(commit?.message || "").split("\n")[0], 160)}`) });
  if (kind === "workflow_run" && action === "completed" && ["failure", "timed_out", "startup_failure"].includes(body.workflow_run?.conclusion)) return found("workflow_run.failed", { workflow: body.workflow_run.name, title: cut(body.workflow_run.display_title, 300), branch: body.workflow_run.head_branch, commit: String(body.workflow_run.head_sha || "").slice(0, 8), result: body.workflow_run.conclusion, url: body.workflow_run.html_url });
  if (kind === "release" && action === "published") return found("release.published", { tag: body.release?.tag_name, title: cut(body.release?.name, 300), url: body.release?.html_url, prerelease: body.release?.prerelease || undefined, text: cut(body.release?.body) });
  return null;
}

function slack(body) {
  const event = body.event || {};
  if (body.type !== "event_callback" || !["app_mention", "message"].includes(event.type)) return null;
  // Edits, joins and anything an app wrote are skipped, so a member that
  // posts to Slack cannot start itself. A person's file share is a message.
  if (event.bot_id || (event.subtype && event.subtype !== "file_share")) return null;
  // One Slack message can arrive as both a mention and a message.
  return { event: event.type, key: `slack:${event.channel || ""}:${event.ts || body.event_id || ""}`, details: compact({ event: event.type, team: body.team_id, channel: event.channel, user: event.user, ts: event.ts, thread_ts: event.thread_ts, text: cut(event.text), files: (event.files || []).map((file) => file?.name).filter(Boolean).slice(0, 20) }) };
}

/** `{ event, key, details }` when the automation listens to this event, else null. */
export function readSourceEvent({ source, events = [], contains = "" }, body, headers = {}) {
  const found = source === "github" ? github(body, headers) : source === "slack" ? slack(body) : null;
  if (!found || !events.includes(found.event)) return null;
  const phrase = contains.trim().toLowerCase();
  const words = [found.details.title, found.details.text, ...(found.details.commits || [])].join("\n").toLowerCase();
  return phrase && !words.includes(phrase) ? null : found;
}

/** A person's choice of source, made safe. Unknown events are dropped; a new source starts with its usual ones. */
export function sourceSettings(input, current = {}) {
  const source = webhookSource(input.source ?? current.source);
  const changed = source.id !== (current.source || "webhook");
  const wanted = Array.isArray(input.events) ? input.events : changed ? null : current.events;
  const events = source.events.filter((event) => wanted ? wanted.includes(event.id) : event.initial).map((event) => event.id);
  return { source: source.id, events, contains: source.id === "webhook" ? "" : String(input.contains ?? (changed ? "" : current.contains) ?? "").trim().slice(0, 120) };
}
