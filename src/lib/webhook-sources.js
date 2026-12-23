// What a webhook automation can listen to (ADR-0349). Shared by the editor
// and the bridge, so the events offered are exactly the events understood.
export const WEBHOOK_SOURCES = [
  { id: "webhook", label: "Anything that sends JSON", events: [] },
  { id: "github", label: "GitHub", events: [
    { id: "issues.opened", label: "Issue opened", initial: true },
    { id: "pull_request.opened", label: "Pull request opened", initial: true },
    { id: "pull_request.review_requested", label: "Review requested" },
    { id: "issue_comment.created", label: "Comment added" },
    { id: "push", label: "Commits pushed" },
    { id: "workflow_run.failed", label: "Workflow failed" },
    { id: "release.published", label: "Release published" },
  ] },
  { id: "slack", label: "Slack", events: [
    { id: "app_mention", label: "App mentioned", initial: true },
    { id: "message", label: "Message posted" },
  ] },
];

export const webhookSource = (id) => WEBHOOK_SOURCES.find((item) => item.id === id) || WEBHOOK_SOURCES[0];

/** The automation's trigger in words, for rows and the bridge's description. */
export function describeWebhook(webhook) {
  const source = webhookSource(webhook?.source);
  if (source.id === "webhook") return "When its webhook is called";
  const names = source.events.filter((event) => webhook?.events?.includes(event.id)).map((event) => event.label.toLowerCase());
  return `${source.label}: ${names.join(", ") || "no events chosen"}`;
}
