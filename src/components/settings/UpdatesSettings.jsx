import { SettingsNotice } from "@/components/settings/SettingsNotice";
import { ArrowDownToLine, RefreshCw, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { UpdateProgress } from "@/components/account/UpdateProgress";
import { SquadFlock } from "@/components/brand/SquadFlock";
import { UpdatePreferences } from "./UpdatePreferences";
import { checkedTime, updateView, updateInstallAction } from "@/lib/update-status";
export function UpdatesSettings({
  updates,
  checking = false,
  error = "",
  operation = {},
  onCheck,
  onDownload,
  onInstall,
  onCancel,
  onOpenReleases,
  renderNotes,
  api,
  onPreferencesChange,
}) {
  const view = updateView(updates, operation, { checking, error });
  const visibleOperation = view.operation;
  const date = checkedTime(updates?.snapshot?.checkedAt);
  const installAction = updateInstallAction(visibleOperation);
  const ready = Boolean(installAction);
  const cancellable = ["checking", "downloading", "verifying"].includes(
    view.phase,
  );
  return (
    <section
      aria-label="Software update"
      className="flex flex-col gap-6"
      data-testid="software-update"
    >
      <div className="flex flex-col gap-3">
        {view.busy ? <UpdatePerch view={view} /> : null}
        <h3
          className="text-xl font-semibold tracking-tight"
          role="status"
          aria-live="polite"
        >
          {view.title}
        </h3>
        <p className="text-sm text-muted-foreground">
          {view.phase === "ready"
            ? "The download is verified. Installing stops any running work first, and paused goals can be resumed afterwards."
            : ["downloading", "verifying"].includes(view.phase)
              ? "Your squad keeps working while this downloads. Installing waits until you choose it."
            : view.phase === "complete"
              ? "Your members, conversations, and settings are here."
              : view.phase === "installer-open"
                ? visibleOperation.message
                : view.phase === "installing" || view.phase === "restarting"
                  ? "Squad will close briefly and reopen with your saved data."
                  : view.preview
                    ? "This local version is newer than the latest public release."
                    : view.available
                      ? "Download in the background, then install when you’re ready."
                      : updates?.status === "offline"
                        ? "Start the Squad service, then try again."
                        : "New releases appear here automatically when checks are enabled."}
        </p>
        <UpdateProgress operation={visibleOperation} bar={false} />
        {view.failure ? (
          <SettingsNotice data-selectable>
            {view.failure}
          </SettingsNotice>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          {ready ? (
            <Button onClick={onInstall} disabled={view.busy || !onInstall}>
              <RotateCw data-icon="inline-start" />
              {installAction}
            </Button>
          ) : view.downloadable && !view.busy ? (
            <Button onClick={onDownload} disabled={checking || !onDownload}>
              <ArrowDownToLine data-icon="inline-start" />
              {view.phase === "failed" ? "Retry download" : "Download update"}
            </Button>
          ) : null}
          {ready && visibleOperation.installMode === "restart" ? (
            <Button variant="ghost" size="sm" onClick={() => onInstall?.({ mode: "installer" })} disabled={view.busy || !onInstall}>Open installer</Button>
          ) : null}
          {cancellable ? (
            <Button variant="outline" size="sm" onClick={onCancel}>
              Cancel download
            </Button>
          ) : null}
          {!view.busy ? (
            <Button
              variant={view.downloadable || ready ? "ghost" : "outline"}
              size="sm"
              onClick={onCheck}
              disabled={checking}
            >
              <RefreshCw data-icon="inline-start" />
              {checking ? "Checking…" : "Check for updates"}
            </Button>
          ) : null}
        </div>
      </div>
      <Separator />
      <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-3 text-sm">
        <dt className="text-muted-foreground">Installed version</dt>
        <dd className="tabular-nums">{view.current || "Unknown"}</dd>
        {view.latest ? (
          <>
            <dt className="text-muted-foreground">Latest public release</dt>
            <dd className="tabular-nums">{view.latest}</dd>
          </>
        ) : null}
      </dl>
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
        <span>
          {date ? (
            <time dateTime={date.toISOString()} title={date.toLocaleString()}>
              Last checked{" "}
              {date.toLocaleTimeString([], {
                hour: "numeric",
                minute: "2-digit",
              })}
            </time>
          ) : (
            "No successful check yet"
          )}
        </span>
        <Button
          variant="link"
          size="sm"
          onClick={onOpenReleases}
          disabled={view.busy}
        >
          Release notes
        </Button>
      </div>
      {view.available && updates?.snapshot?.notes ? (
        <div data-selectable>
          <h4 className="mb-3 text-sm font-medium">What’s new</h4>
          {renderNotes?.(updates.snapshot.notes)}
        </div>
      ) : null}
      {view.available && !view.downloadable ? (
        <p className="text-sm text-muted-foreground">
          An installer for this computer isn’t available yet. See Release notes
          for downloads.
        </p>
      ) : null}
      {api ? <UpdatePreferences api={api} onChange={onPreferencesChange} /> : null}
    </section>
  );
}

// The perch while the updater works (ADR-0245). With a measured download it is
// the progress bar itself, so it carries the progressbar role; any other busy
// step only shows the waiting hop, never a bar that measures nothing.
function UpdatePerch({ view }) {
  const measured = view.phase === "downloading" && view.percent !== null;
  return (
    <div
      className="py-1"
      data-testid="update-perch"
      {...(measured
        ? { role: "progressbar", "aria-label": "Update download", "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": view.percent, "aria-valuetext": `${view.percent}%` }
        : {})}
    >
      <SquadFlock mood={measured ? "progress" : "waiting"} progress={view.percent} count={4} size={28} gap={10} track={measured ? 320 : 0} className="mx-0 max-w-full" />
    </div>
  );
}
