import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ownershipFetch } from "@/lib/ownership-client";
import { hasOwnerKey, loadOwnerKey, ownerKeyProblem, ownerKeyReady } from "@/lib/owner-key";

const read = async (path, init) => {
  const response = await ownershipFetch(path, init);
  const envelope = await response.json().catch(() => ({}));
  if (!response.ok || envelope.success !== true) throw Object.assign(new Error(envelope.error || "Squad didn't answer."), { code: envelope.code });
  return envelope.data;
};
const spaced = (code) => `${code.slice(0, 3)} ${code.slice(3)}`;

// ADR-0305: who may change this Squad. One quiet line under the window's top,
// like the update notice, only when this window can't save: a browser that
// isn't paired yet (with the pairing), Squad's own window without its key
// (why, and Try again), or a service that started without its key.
export function OwnerAccessNotice() {
  const [state, setState] = useState(null);
  const [pairing, setPairing] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const timer = useRef(0);

  const check = useCallback(async () => {
    try {
      await ownerKeyReady();
      const caller = await read("/api/ownership/caller");
      if (caller.gate !== "enforce" && caller.gate !== "locked") return setState(null);
      if (caller.gate === "locked") return setState({ kind: "locked" });
      if (hasOwnerKey() || caller.kind === "owner") return setState(null);
      setState(ownerKeyProblem() === "browser" ? { kind: "browser" } : { kind: "window", reason: ownerKeyProblem() });
    } catch { setState(null); }
  }, []);
  useEffect(() => { void check(); return () => window.clearTimeout(timer.current); }, [check]);

  const poll = useCallback((id) => {
    timer.current = window.setTimeout(async () => {
      try {
        const answer = await read(`/api/ownership/pair/${id}`);
        if (answer.state === "paired") { window.location.reload(); return; }
        if (answer.state === "expired") { setPairing(null); setError("The code expired. Start again to get a new one."); return; }
        poll(id);
      } catch (failure) { setError(failure.message); }
    }, 2000);
  }, []);

  async function startPairing() {
    setBusy(true); setError("");
    try { const started = await read("/api/ownership/pair/start", { method: "POST", body: "{}", headers: { "content-type": "application/json" } }); setPairing(started); poll(started.id); }
    catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }
  async function retryKey() {
    setBusy(true); setError("");
    await loadOwnerKey();
    await check();
    if (!hasOwnerKey()) setError(ownerKeyProblem() || "Squad's app still has no key for this window.");
    setBusy(false);
  }

  if (!state) return null;
  const line = "flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border/65 px-6 py-2 text-sm";
  if (state.kind === "locked") {
    return <div data-testid="owner-access-notice" role="status" className={line}>
      <p className="min-w-0 flex-1">Nothing can be changed right now. <span className="text-muted-foreground">{ownerKeyProblem() && ownerKeyProblem() !== "browser" ? ownerKeyProblem() : "Squad's service started without its key. If Squad was just updated, it restarts with its key once running work finishes; otherwise quit Squad and open it again."}</span></p>
    </div>;
  }
  if (state.kind === "window") {
    return <div data-testid="owner-access-notice" role="status" className={line}>
      <p className="min-w-0 flex-1">This window can't save changes. <span className="text-muted-foreground">{state.reason || "Squad's app has no key for it."}</span></p>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void retryKey()}>{busy ? "Trying…" : "Try again"}</Button>
      {error ? <p role="alert" className="w-full text-destructive">{error}</p> : null}
    </div>;
  }
  return <div data-testid="owner-access-notice" role="status" className={line}>
    {pairing
      ? <p className="min-w-0 flex-1">Code <span className="font-mono font-medium">{spaced(pairing.code)}</span>. <span className="text-muted-foreground">Approve it in the Squad app under Settings › Access. Waiting…</span></p>
      : <p className="min-w-0 flex-1">This browser can look around but can't change anything. <span className="text-muted-foreground">Pair it with Squad to make changes here.</span></p>}
    {pairing
      ? <Button size="sm" variant="ghost" onClick={() => { window.clearTimeout(timer.current); setPairing(null); }}>Cancel</Button>
      : <Button size="sm" variant="outline" disabled={busy} onClick={() => void startPairing()}>{busy ? "Starting…" : "Pair this browser"}</Button>}
    {error ? <p role="alert" className="w-full text-destructive">{error}</p> : null}
  </div>;
}
