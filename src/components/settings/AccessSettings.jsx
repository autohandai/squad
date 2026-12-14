import { SettingsNotice } from "@/components/settings/SettingsNotice";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const MCP_COMMAND = "/Applications/Autohand Squad.app/Contents/MacOS/squad";
const mcpConfig = (token) => JSON.stringify({ mcpServers: { "autohand-squad": { command: MCP_COMMAND, args: ["mcp"], env: { AUTOHAND_SQUAD_MCP_TOKEN: token } } } }, null, 2);

// ADR-0305: who besides this window may change the Squad. MCP clients get a
// token each, shown once; a browser is paired with the code it shows. Divider
// rows, no cards (DESIGN.md › Settings).
export function AccessSettings({ api }) {
  const [tokens, setTokens] = useState([]);
  const [label, setLabel] = useState("");
  const [created, setCreated] = useState(null);
  const [code, setCode] = useState("");
  const [paired, setPaired] = useState(0);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function refresh() {
    const [list, caller] = await Promise.all([api("/api/ownership/tokens"), api("/api/ownership/caller")]);
    setTokens(list.tokens || []); setPaired(caller.pairedBrowsers || 0);
  }
  useEffect(() => { void refresh().catch((failure) => setError(failure.message)); }, []);
  async function run(name, action) {
    setBusy(name); setError(""); setMessage("");
    try { await action(); await refresh(); } catch (failure) { setError(failure.message || "That didn't work."); } finally { setBusy(""); }
  }

  return <div className="max-w-2xl space-y-8 text-sm">
    <section className="space-y-3">
      <div>
        <h4 className="font-medium">MCP clients</h4>
        <p className="mt-1 text-muted-foreground">Claude Desktop, Cursor and other MCP clients connect with a token of their own. A client can run work and manage members, but can't change permissions, approve requests, sign in or create tokens.</p>
      </div>
      <div className="divide-y divide-border/65 border-y border-border/65">
        {tokens.map((token) => <div key={token.id} className="flex items-center gap-3 py-2">
          <span className="min-w-0 flex-1 truncate">{token.label}</span>
          <span className="text-xs text-muted-foreground">{new Date(token.createdAt).toLocaleDateString()}</span>
          <Button size="sm" variant="ghost" disabled={Boolean(busy)} onClick={() => void run(`revoke-${token.id}`, () => api(`/api/ownership/tokens/${token.id}`, { method: "DELETE" }))}>Remove</Button>
        </div>)}
        <form className="flex items-center gap-3 py-2" onSubmit={(event) => { event.preventDefault(); void run("create", async () => { const minted = await api("/api/ownership/tokens", { method: "POST", body: JSON.stringify({ kind: "mcp", label: label.trim() }) }); setCreated(minted); setLabel(""); }); }}>
          <Input aria-label="MCP client name" placeholder="Client name, e.g. Claude Desktop" value={label} onChange={(event) => setLabel(event.target.value)} className="h-8 flex-1" />
          <Button size="sm" variant="outline" type="submit" disabled={!label.trim() || Boolean(busy)}>{busy === "create" ? "Creating…" : "Connect a client"}</Button>
        </form>
      </div>
      {created ? <div data-testid="mcp-token-created" className="space-y-2">
        <p>Add this to {created.label}'s MCP settings. <span className="text-muted-foreground">The token is shown only now.</span></p>
        <pre className="overflow-x-auto rounded-md bg-muted/50 p-3 font-mono text-xs leading-5">{mcpConfig(created.token)}</pre>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => void navigator.clipboard?.writeText(mcpConfig(created.token)).then(() => setMessage("Copied."))}>Copy</Button>
          <Button size="sm" variant="ghost" onClick={() => setCreated(null)}>Done</Button>
        </div>
      </div> : null}
    </section>
    <section className="space-y-3">
      <div>
        <h4 className="font-medium">Browsers</h4>
        <p className="mt-1 text-muted-foreground">Squad opened in a web browser can only look until it's paired. Type the code the browser shows.</p>
      </div>
      <form className="flex items-center gap-3 border-y border-border/65 py-2" onSubmit={(event) => { event.preventDefault(); void run("pair", async () => { await api("/api/ownership/pair/approve", { method: "POST", body: JSON.stringify({ code }) }); setCode(""); setMessage("Paired. The browser can make changes until Squad restarts."); }); }}>
        <Input aria-label="Pairing code" inputMode="numeric" placeholder="123 456" value={code} onChange={(event) => setCode(event.target.value)} className="h-8 w-32 font-mono" />
        <Button size="sm" variant="outline" type="submit" disabled={code.replace(/\D/g, "").length !== 6 || Boolean(busy)}>{busy === "pair" ? "Pairing…" : "Pair browser"}</Button>
        <span className="flex-1 text-right text-xs text-muted-foreground">{paired ? `${paired} paired` : "None paired"}</span>
        {paired ? <Button size="sm" variant="ghost" type="button" disabled={Boolean(busy)} onClick={() => void run("forget", () => api("/api/ownership/pair/forget", { method: "POST", body: "{}" }))}>Unpair all</Button> : null}
      </form>
    </section>
    {message ? <p role="status" className="text-muted-foreground">{message}</p> : null}
    {error ? <SettingsNotice role="alert">{error}</SettingsNotice> : null}
  </div>;
}
