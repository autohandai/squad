// List rows short enough to read (ADR-0356). A list answers "which one?"; the
// matching get_/read_ tool answers "what does it say?". Empty fields are left
// out, long text is cut with an ellipsis, and every list says how many there
// are in all, so nothing is missing without a word.

const clip = (value, limit) => { const text = String(value ?? '').trim(); return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text; };
/** The row without fields that say nothing: "", null, undefined, []. */
export const filled = (row) => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== '' && value !== null && value !== undefined && !(Array.isArray(value) && !value.length)));

/**
 * A list as it always was while that is small, short rows once it isn't.
 * Apps written for the full lists keep working without asking for them, and
 * nobody loads a large library by accident (ADR-0356).
 */
export const FULL_LIST_CHARS = 20_000;
export const fitsWhole = (value) => JSON.stringify(value).length <= FULL_LIST_CHARS;
export const SHORTENED = 'Shortened because the full list is large. Pass detail:"full" for every field.';

export function memoryRow(entry = {}) {
  const text = clip(entry.text, 400), title = clip(entry.title, 120);
  return filled({
    id: entry.id, text, truncated: String(entry.text ?? '').trim().length > 400 || undefined,
    // A one-line memory is its own title.
    title: text.startsWith(title.replace(/…$/, '')) ? '' : title,
    kind: entry.kind, scope: entry.scope, ownerId: entry.ownerId, authorName: entry.authorName, tags: entry.tags,
    workspace: entry.workspace, sourceLabel: entry.sourceLabel, sharedWith: entry.sharedWith, editable: entry.editable, createdAt: entry.createdAt, updatedAt: entry.updatedAt,
  });
}

export function routineRow(routine = {}) {
  const last = routine.lastRun;
  return filled({
    id: routine.id, memberId: routine.memberId, title: routine.title, instructions: clip(routine.instructions, 200),
    enabled: routine.enabled, trigger: routine.trigger, description: routine.description, schedule: routine.schedule, webhook: routine.webhook, mailAddress: routine.mailAddress,
    nextAt: routine.nextAt, running: Boolean(routine.activeRun) || undefined, problems: routine.problems,
    lastRun: last ? filled({ id: last.id, status: last.status, startedAt: last.startedAt, finishedAt: last.finishedAt, note: clip(last.note || last.reason || last.preview || last.reply, 160) }) : null,
  });
}

export function artifactRow(artifact = {}) {
  return filled({
    id: artifact.id, title: artifact.title, description: clip(artifact.description, 200), kind: artifact.kind, filename: artifact.filename, size: artifact.size,
    ownerId: artifact.ownerId, authorName: artifact.authorName, revision: artifact.revision, updatedAt: artifact.updatedAt || artifact.createdAt, href: artifact.href, downloadUrl: artifact.downloadUrl,
  });
}

export function taskRow(task = {}) {
  return filled({
    id: task.id, memberId: task.memberId, title: task.title, detail: clip(task.detail, 200), status: task.status, due: task.due, source: task.source,
    from: task.assignment?.fromName, delivery: task.assignment?.state, outcome: clip(task.outcome, 300), createdAt: task.createdAt, updatedAt: task.updatedAt, doneAt: task.doneAt,
  });
}
