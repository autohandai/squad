// What may leave the computer when "Include message text" is off (ADR-0354).
// An allowlist: a new attribute stays home until someone adds it here.
const SAFE = new Set([
  "event.name", "event.domain", "error.type", "http.request.method", "http.response.status_code", "process.exit_code",
  "log.source", "autohand.harness", "autohand.activity.kind", "autohand.activity.status", "autohand.activity.source",
  "autohand.cold_start.kind", "autohand.session.prompts", "autohand.workflow.step_id",
  "harness", "transport", "status", "provider", "model", "durationMs", "tokens", "inputTokens", "outputTokens", "steps", "agentId", "runId",
]);
const SAFE_ID = /^autohand\.(?:member|related_member|run|channel|task|workflow|message|thread|routine)\.id$/;
const SAFE_PREFIX = /^(?:gen_ai\.(?!input\.|output\.|system_instructions|tool\.call\.(?:arguments|result)|tool\.definitions|agent\.description)|autohand\.run\.)/;
export const safeAttribute = (key) => SAFE.has(key) || SAFE_ID.test(key) || SAFE_PREFIX.test(key);

/**
 * The record without anything a person or a member wrote. A record with no
 * `event.name` is a raw line of a reply, a command or its output, so there is
 * nothing to send: null.
 */
export function withoutContent(record) {
  const name = record.attributes?.find((item) => item.key === "event.name")?.value?.stringValue;
  if (!name) return null;
  return { ...record, body: { stringValue: name }, attributes: record.attributes.filter((item) => safeAttribute(item.key)) };
}

/** An engine may title a tool with the file or command it touches. */
export const safeToolName = (name) => (/^[A-Za-z][\w.:-]{0,79}$/.test(String(name || "")) || /^fs\/\w+$/.test(String(name || "")) ? String(name) : "tool");
