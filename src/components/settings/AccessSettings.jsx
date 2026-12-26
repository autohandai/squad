import { SettingsNotice } from "@/components/settings/SettingsNotice";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const MCP_COMMAND = "/Applications/Autohand Squad.app/Contents/MacOS/squad";
const mcpConfig = (token) => JSON.stringify({ mcpServers: { "autohand-squad": { command: MCP_COMMAND, args: ["mcp"], env: { AUTOHAND_SQUAD_MCP_TOKEN: token } } } }, null, 2);

const ACCESS = [
  { id: "full", label: "Everything", detail: "Members, channels and settings, including deleting them" },
  { id: "work", label: "Give work", detail: "Messages, tasks and automations. No settings, no deleting" },
  { id: "read", label: "Read only", detail: "Changes nothing" },
];
const GROUPS = [
  { id: "chat", label: "Chat", detail: "Talk to members and channels, read the library" },
  { id: "tasks", label: "Tasks", detail: "Assign and follow work, review changes, run automations" },
  { id: "admin", label: "Admin", detail: "Profiles, engines, channels, backups" },
];
const groupsLabel = (ids) => (!ids?.length ? "All tools" : ids.map((id) => GROUPS.find((row) => row.id === id)?.label || id).join(", "));
const accessLabel = (id) => ACCESS.find((row) => row.id === id)?.label || ACCESS[0].label;

// ADR-0305: who besides this window may change the Squad. MCP clients get a
// token each, shown once; a browser is paired with the code it shows. Divider
// rows, no cards (DESIGN.md › Settings).
export function AccessSettings({ api }) {
  const [tokens, setTokens] = useState([]);
  const [label, setLabel] = useState("");
  const [created, setCreated] = useState(null);
  const [access, setAccess] = useState("full");
  const [memberIds, setMemberIds] = useState([]);
  const [groups, setGroups] = useState([]);
  const [members, setMembers] = useState([]);
  const [code, setCode] = useState("");
  const [paired, setPaired] = useState(0);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function refresh() {
    const [list, caller] = await Promise.all([api("/api/ownership/tokens"), api("/api/ownership/caller")]);
    setTokens(list.tokens || []); setPaired(caller.pairedBrowsers || 0);
  }
  const nameOf = (id) => members.find((row) => row.id === id)?.name || "a removed member";
  const membersLabel = (ids) => (!ids?.length ? "All members" : ids.length > 2 ? `${ids.length} members` : ids.map(nameOf).join(", "));
  useEffect(() => { void api("/api/owned/members").then((data) => setMembers(data.members || []), () => {}); }, [api]);
  useEffect(() => { void refresh().catch((failure) => setError(failure.message)); }, []);
  async function run(name, action) {
    setBusy(name); setError(""); setMessage("");
    try { await action(); await refresh(); } catch (failure) { setError(failure.message || "That didn't work."); } finally { setBusy(""); }
  }

  return <div className="max-w-2xl space-y-8 text-sm">
    <section className="space-y-3">
      <div>
        <h4 className="font-medium">MCP clients</h4>
        <p className="mt-1 text-muted-foreground">Claude Desktop, Cursor and other MCP clients connect with a token of their own. Choose what each may do and which members it sees. No client can change permissions, approve requests, sign in or create tokens.</p>
      </div>
      <div className="divide-y divide-border/65 border-y border-border/65">
        {tokens.map((token) => <div key={token.id} className="flex items-center gap-3 py-2">
          <span className="min-w-0 flex-1 truncate">{token.label}<span className="ml-2 text-xs text-muted-foreground">{accessLabel(token.scope?.access)} · {membersLabel(token.scope?.memberIds)}{token.scope?.groups?.length ? ` · ${groupsLabel(token.scope.groups)}` : ""}</span></span>
          <span className="text-xs text-muted-foreground">{new Date(token.createdAt).toLocaleDateString()}</span>
          <Button size="sm" variant="ghost" disabled={Boolean(busy)} onClick={() => void run(`revoke-${token.id}`, () => api(`/api/ownership/tokens/${token.id}`, { method: "DELETE" }))}>Remove</Button>
        </div>)}
        <form className="flex flex-wrap items-center gap-2 py-2" onSubmit={(event) => { event.preventDefault(); void run("create", async () => { const minted = await api("/api/ownership/tokens", { method: "POST", body: JSON.stringify({ kind: "mcp", label: label.trim(), access, memberIds, groups }) }); setCreated(minted); setLabel(""); setAccess("full"); setMemberIds([]); setGroups([]); }); }}>
          <Input aria-label="MCP client name" placeholder="Client name, e.g. Claude Desktop" value={label} onChange={(event) => setLabel(event.target.value)} className="h-8 min-w-48 flex-1" />
          <Select value={access} onValueChange={setAccess}>
            <SelectTrigger size="sm" aria-label="What it may do" className="w-32"><SelectValue>{accessLabel(access)}</SelectValue></SelectTrigger>
            <SelectContent>{ACCESS.map((row) => <SelectItem key={row.id} value={row.id} textValue={row.label}><span className="block">{row.label}</span><span className="block text-xs text-muted-foreground">{row.detail}</span></SelectItem>)}</SelectContent>
          </Select>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button type="button" size="sm" variant="outline" aria-label={`Which members: ${membersLabel(memberIds)}`} className="max-w-44"><span className="truncate">{membersLabel(memberIds)}</span></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-h-72 w-56">
              <DropdownMenuCheckboxItem checked={!memberIds.length} onSelect={(event) => event.preventDefault()} onCheckedChange={() => setMemberIds([])}>All members</DropdownMenuCheckboxItem>
              {members.map((row) => <DropdownMenuCheckboxItem key={row.id} checked={memberIds.includes(row.id)} onSelect={(event) => event.preventDefault()} onCheckedChange={(on) => setMemberIds((ids) => (on ? [...ids, row.id] : ids.filter((id) => id !== row.id)))}>{row.name}</DropdownMenuCheckboxItem>)}
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button type="button" size="sm" variant="outline" aria-label={`Which tools: ${groupsLabel(groups)}`} className="max-w-44"><span className="truncate">{groupsLabel(groups)}</span></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-72">
              <DropdownMenuCheckboxItem checked={!groups.length} onSelect={(event) => event.preventDefault()} onCheckedChange={() => setGroups([])}>All tools</DropdownMenuCheckboxItem>
              {GROUPS.map((row) => <DropdownMenuCheckboxItem key={row.id} checked={groups.includes(row.id)} onSelect={(event) => event.preventDefault()} onCheckedChange={(on) => setGroups((ids) => GROUPS.map((group) => group.id).filter((id) => (id === row.id ? on : ids.includes(id))))}><span><span className="block">{row.label}</span><span className="block text-xs text-muted-foreground">{row.detail}</span></span></DropdownMenuCheckboxItem>)}
            </DropdownMenuContent>
          </DropdownMenu>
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
