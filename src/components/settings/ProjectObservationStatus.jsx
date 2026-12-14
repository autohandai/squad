import { SettingsNotice } from "./SettingsNotice";

function groupProblems(items, agents, describeError) {
  const names = new Map(agents.map(member => [member.id, member.name]));
  const groups = new Map();
  for (const item of items) {
    const raw = String(item.error || item.unsupported?.message || item.reason || "");
    const missing = /\bENOENT\b[^']*'([^']+)'/.exec(raw);
    const local = !missing && (item.errorKind === "inference_destination_blocked" ||
      (!item.error && (item.reviewMode === "local-marker" || item.unsupported?.kind === "inference_destination_blocked")) ||
      /Automatic model review is unavailable for this Autohand provider/i.test(raw));
    const key = missing ? "missing" : local ? "local" : raw;
    const group = groups.get(key) || { local, missing: Boolean(missing), members: new Map(), messages: new Set() };
    const name = names.get(item.memberId) || item.memberName || "Unknown member";
    group.members.set(item.memberId || name, name);
    if (missing) group.messages.add(`${name} · ${missing[1]}`);
    else if (raw) group.messages.add(describeError(raw));
    groups.set(key, group);
  }
  return [...groups.values()];
}

export function ProjectObservationStatus({ observer, agents, describeError }) {
  if (observer?.error) return <SettingsNotice role="status">{describeError(observer.error)}</SettingsNotice>;
  const snapshot = observer?.snapshot;
  if (!snapshot) return null;
  if (!snapshot.running || !snapshot.settings?.observeAssignedProjects) {
    return <p className="text-xs text-muted-foreground">Project observation is paused.</p>;
  }
  const observations = snapshot.observations || [];
  const problems = observations.filter(item => item.error || item.status === "unsupported" || item.unsupported);
  const groups = groupProblems(problems, agents, describeError);
  return <>
    {snapshot.activeMemberId || !groups.length ? (
      <p className="text-xs text-muted-foreground">{snapshot.activeMemberId ? "A member is reviewing a project." : "Watching assigned projects."}</p>
    ) : null}
    {groups.map(({ local, missing, messages, members }) => {
      const count = members.size;
      const people = [...members.values()].join(", ");
      const message = [...messages][0];
      const heading = local ? "Local checks only" : missing ? "Project folder unavailable" : "Project review interrupted";
      return (
        <SettingsNotice key={heading + message} tone={local ? "info" : "error"} role="status" title={heading}
          detailLabel={`${count} ${count === 1 ? "member" : "members"} · Details`}
          detail={<>
            {!missing && <p>{people}</p>}
            {(local || missing) && [...messages].map(text => <p key={text}>{text}</p>)}
          </>}>
          {local ? "This provider can’t review projects automatically. Squad still checks TODO and FIXME notes locally. Ask in chat for a deeper review."
            : missing ? "Restore the folder or remove it from the member’s projects."
            : message || "Check the member’s project and provider settings."}
        </SettingsNotice>
      );
    })}
  </>;
}
