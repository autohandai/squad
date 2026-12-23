import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink, MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { SettingsNotice } from "@/components/settings/SettingsNotice";
import { cancelHarnessLogin, harnessLoginStatus, readinessLabel, readinessTone, startHarnessLogin } from "@/lib/harness";

const rowKey = (engine, account) => `${engine}:${account || "default"}`;

// ADR-0348: every sign-in Claude Code and Codex have on this computer. The
// default row is the person's own (~/.claude, ~/.codex): it can be signed in
// here but never renamed or removed. Divider rows, no cards.
export function EngineAccountsSettings({ api }) {
  const [engines, setEngines] = useState(null);
  const [names, setNames] = useState({});
  const [signIn, setSignIn] = useState(null);
  const [renaming, setRenaming] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const timer = useRef(null);

  const load = useCallback(async (refresh = false) => setEngines((await api(`/api/engine-accounts${refresh ? "?refresh=1" : ""}`)).engines), [api]);
  useEffect(() => { void load().catch((failure) => setError(failure.message)); return () => window.clearInterval(timer.current); }, [load]);

  async function run(key, action) {
    setBusy(key); setError("");
    try { await action(); return true; } catch (failure) { setError(failure.message || "That didn't work."); return false; } finally { setBusy(""); }
  }
  async function begin(engine, account) {
    const key = rowKey(engine, account);
    window.clearInterval(timer.current);
    setError(""); setSignIn({ key, state: "starting" });
    try {
      setSignIn({ ...(await startHarnessLogin(api, engine, account)), key });
      timer.current = window.setInterval(async () => {
        try {
          const flow = await harnessLoginStatus(api, engine, account);
          if (flow.state === "running") { setSignIn({ ...flow, key }); return; }
          window.clearInterval(timer.current);
          await load(true);
          setSignIn(flow.state === "done" ? null : { ...flow, key });
        } catch (failure) { window.clearInterval(timer.current); setSignIn({ key, state: "failed", error: failure.message }); }
      }, 2000);
    } catch (failure) { setSignIn({ key, state: "failed", error: failure.message }); }
  }
  async function cancel(engine, account) {
    window.clearInterval(timer.current); setSignIn(null);
    await run("cancel", () => cancelHarnessLogin(api, engine, account));
  }

  if (!engines) return error ? <SettingsNotice role="alert">{error}</SettingsNotice> : <p className="text-sm text-muted-foreground">Checking accounts…</p>;

  function accountRow(engine, item, account = "") {
    const key = rowKey(engine.id, account), flow = signIn?.key === key ? signIn : null;
    const waiting = flow && ["starting", "running"].includes(flow.state);
    const label = item.account?.email || item.account?.label || "";
    const name = account ? item.accountName : "Default account";
    return (
      <li key={key} className="py-2.5" data-account-row={key}>
        <div className="flex min-h-8 items-center gap-3">
          {renaming?.key === key ? (
            <form className="flex min-w-0 flex-1 items-center gap-2" onSubmit={(event) => { event.preventDefault(); void run(key, async () => { await api(`/api/engine-accounts/${engine.id}/${account}`, { method: "PATCH", body: JSON.stringify({ name: renaming.name }) }); await load(); setRenaming(null); }); }}>
              <Input autoFocus aria-label="Account name" className="h-8 flex-1" maxLength={60} value={renaming.name} onChange={(event) => setRenaming({ key, name: event.target.value })} />
              <Button size="sm" type="submit" variant="outline" disabled={!renaming.name.trim() || Boolean(busy)}>Save</Button>
              <Button size="sm" type="button" variant="ghost" onClick={() => setRenaming(null)}>Cancel</Button>
            </form>
          ) : (
            <>
              <span className="min-w-0 flex-1">
                <span className="block truncate">{name}</span>
                <span className="block truncate text-xs text-muted-foreground"><span className={readinessTone(item.status)}>{item.status === "ready" ? "Signed in" : item.status === "setup-required" ? "Not signed in" : readinessLabel(item.status)}</span>{label ? ` · ${label}` : ""}</span>
              </span>
              {waiting ? <Button size="sm" variant="ghost" onClick={() => void cancel(engine.id, account)}>Cancel</Button>
                : item.status === "setup-required" ? <Button size="sm" variant="outline" disabled={Boolean(busy)} aria-label={`Sign in to ${engine.label}, ${name}`} onClick={() => void begin(engine.id, account)}>Sign in</Button> : null}
              {account ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild><Button size="icon-sm" variant="ghost" aria-label={`${name} options`} disabled={Boolean(busy)}><MoreHorizontal className="size-4" /></Button></DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => setRenaming({ key, name: item.accountName })}>Rename</DropdownMenuItem>
                    {item.status === "ready" ? <DropdownMenuItem onSelect={() => void begin(engine.id, account)}>Sign in again</DropdownMenuItem> : null}
                    <DropdownMenuItem variant="destructive" onSelect={() => setRemoving({ engine, account, name })}>Remove</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </>
          )}
        </div>
        {waiting ? (
          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground" role="status">
            Waiting for the browser. Choose the account you want there.
            {flow.url ? <a href={flow.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline">Open the sign-in page<ExternalLink className="size-3" aria-hidden="true" /></a> : null}
            {flow.code ? <span>Code: <code className="font-mono text-foreground">{flow.code}</code></span> : null}
          </p>
        ) : null}
        {flow?.state === "failed" ? <p className="mt-1 text-xs text-destructive" role="alert">{flow.error || "Sign-in did not complete."}</p> : null}
      </li>
    );
  }

  return (
    <div className="max-w-2xl space-y-8 text-sm" data-testid="engine-accounts">
      {engines.map((engine) => (
        <section key={engine.id} aria-label={engine.label}>
          <h2 className="font-medium">{engine.label}</h2>
          {engine.status === "not-detected" ? <p className="mt-1 text-muted-foreground">{engine.label} isn't installed on this computer.</p> : (
            <ul className="mt-2 divide-y divide-border/65 border-y border-border/65">
              {accountRow(engine, engine)}
              {(engine.accounts || []).map((item) => accountRow(engine, item, item.accountId))}
              <li className="py-2">
                <form className="flex items-center gap-3" onSubmit={(event) => { event.preventDefault(); void run(`add-${engine.id}`, async () => {
                  const added = await api("/api/engine-accounts", { method: "POST", body: JSON.stringify({ engine: engine.id, name: names[engine.id] }) });
                  setNames((current) => ({ ...current, [engine.id]: "" })); await load(); void begin(engine.id, added.id);
                }); }}>
                  <Input aria-label={`New ${engine.label} account name`} placeholder="Account name, e.g. Work" maxLength={60} className="h-8 flex-1" value={names[engine.id] || ""} onChange={(event) => setNames((current) => ({ ...current, [engine.id]: event.target.value }))} />
                  <Button size="sm" type="submit" variant="outline" disabled={!String(names[engine.id] || "").trim() || Boolean(busy)}>Add and sign in</Button>
                </form>
              </li>
            </ul>
          )}
        </section>
      ))}
      <p className="text-xs leading-5 text-muted-foreground">Each account keeps its own sign-in, settings and conversations on this computer. Choose one under Runs with on a member, or add it as a fallback. Accounts stay out of backups and shared teams.</p>
      {error ? <SettingsNotice role="alert">{error}</SettingsNotice> : null}
      <Dialog open={Boolean(removing)} onOpenChange={(open) => { if (!open && busy !== "remove") setRemoving(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove {removing?.name}?</DialogTitle>
            <DialogDescription>Squad signs this {removing?.engine.label} account out and deletes its settings and conversations from this computer. Members that run with it stop until you choose another account, unless they have a fallback.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" disabled={busy === "remove"} onClick={() => setRemoving(null)}>Cancel</Button>
            <Button variant="destructive" disabled={busy === "remove"} onClick={() => void run("remove", async () => { await api(`/api/engine-accounts/${removing.engine.id}/${removing.account}`, { method: "DELETE" }); await load(); }).then(() => setRemoving(null))}>{busy === "remove" ? "Removing…" : "Remove account"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
