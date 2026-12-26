import { useEffect, useState } from "react";
import { Check, ChevronDown, Folder, FolderOpen, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Command as CommandRoot, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

export function MemberWorkspacePicker({ name, workspace, choices, onChoose, onBrowse, onGive, onRemove, api }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const folderName = workspace?.replace(/[/\\]+$/, "").split(/[/\\]/).pop();
  const search = query.trim().toLowerCase();
  const folders = choices.filter(item => `${item.label} ${item.path}`.toLowerCase().includes(search));

  const [common, setCommon] = useState([]);
  useEffect(() => {
    if (!open || !api) return undefined;
    let live = true;
    api("/api/folders/common").then((data) => { if (live) setCommon(data?.folders || []); }, () => {});
    return () => { live = false; };
  }, [open, api]);
  const inside = (path) => choices.some((item) => path === item.path || path.startsWith(`${item.path}/`));
  const offered = onGive ? common.filter((item) => !inside(item.path) && item.name.toLowerCase().includes(search)) : [];

  async function change(run, path) {
    setBusy(true); setError("");
    try { await run(path); } catch (failure) { setError(failure.message || "Could not change the folders."); } finally { setBusy(false); }
  }

  async function choose(path) {
    setBusy(true);
    setError("");
    try {
      await onChoose(path);
      setOpen(false);
    } catch (failure) {
      setError(failure.message || "Could not change the working folder.");
    } finally { setBusy(false); }
  }

  async function browse() {
    setBusy(true);
    setError("");
    try {
      const path = await onBrowse();
      if (path) { await onChoose(path); setOpen(false); }
    } catch (failure) {
      if (!/cancelled/i.test(failure.message || "")) setError(failure.message || "Could not open the folder chooser.");
    } finally { setBusy(false); }
  }

  return (
    <Popover open={open} onOpenChange={next => { if (!busy) { setOpen(next); setQuery(""); setError(""); } }}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" className="h-9 min-w-0 max-w-72 gap-2 rounded-md px-2 text-muted-foreground" aria-label={`Workspace for ${name}: ${workspace || "Choose a folder"}`} title={workspace || "Choose a working folder"}>
          <Folder className="size-4 shrink-0" />
          <span className="truncate">{folderName || "Choose a folder"}</span>
          <ChevronDown className="size-3.5 shrink-0" />
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" sideOffset={8} className="w-[min(23rem,calc(100vw-2rem))] p-0" aria-label="Working folder">
        <div className="px-3 py-3">
          <p className="text-sm font-medium">{name}’s folders</p>
          <p className="mt-1 break-all text-xs text-muted-foreground">{choices.length ? `${choices.length} assigned ${choices.length === 1 ? "folder" : "folders"}. Choose where ${name} works.` : `Give ${name} access to a working folder.`}</p>
        </div>
        <CommandRoot shouldFilter={false} className="bg-transparent">
          <CommandInput value={query} onValueChange={setQuery} placeholder="Search assigned folders…" aria-label="Find a working folder" disabled={busy} />
          <CommandList className="max-h-48 p-1">
            {folders.map(item => (
              <CommandItem key={item.path} value={item.path} disabled={busy} onSelect={() => void choose(item.path)} className="items-start gap-2 py-2">
                <Folder className="mt-0.5 size-4 shrink-0" />
                <span className="min-w-0 flex-1"><span className="block truncate">{item.label}</span><span className="block break-all text-xs leading-4 text-muted-foreground" title={item.path}>{item.path}</span></span>
                {item.path === workspace ? <Check className="mt-0.5 size-4 shrink-0" /> : null}
                {onRemove && choices.length > 1 ? (
                  <button type="button" disabled={busy} aria-label={`Remove ${item.label} from ${name}’s folders`} title="Remove" className="-my-1 grid size-7 shrink-0 place-items-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                    onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); void change(onRemove, item.path); }}><X className="size-3.5" /></button>
                ) : null}
              </CommandItem>
            ))}
            {!folders.length ? <p className="px-2 py-3 text-xs text-muted-foreground">{choices.length ? "No matching folders." : "No folders assigned yet."}</p> : null}
          </CommandList>
        </CommandRoot>
        {offered.length ? <div className="border-t px-1 py-1" role="group" aria-label="Common folders">
          {offered.map(item => <Button key={item.path} type="button" variant="ghost" size="sm" className="w-full justify-start font-normal" disabled={busy} onClick={() => void change(onGive, item.path)}><Plus className="size-4" />Give access to {item.name}</Button>)}
        </div> : null}
        <div className="border-t px-1 py-1">
          <Button type="button" variant="ghost" size="sm" className="w-full justify-start" disabled={busy} onClick={() => void browse()}><FolderOpen className="size-4" />Add a folder and grant access…</Button>
        </div>
        {busy ? <p className="px-3 pb-2 text-xs text-muted-foreground" role="status">Updating folders…</p> : null}
        {error ? <p className="px-3 pb-3 text-xs text-destructive" role="alert">{error}</p> : null}
      </PopoverContent>
    </Popover>
  );
}
