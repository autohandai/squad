import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Maximize2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { ConnectorRequest } from "@/components/chat/ConnectorOffer";
import { FolderRequest } from "@/components/chat/FolderOffer";
import { fluidKey, readFluidState, saveFluidState } from "@/lib/fluid-state";
import { ownedLocalStorage } from "@/lib/owned-storage";
import templates from "./live-ui.json";

function https(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : undefined;
  } catch { return undefined; }
}

export function ResearchImage({ src, alt, thumbnail = false }) {
  const [status, setStatus] = useState("loading");
  const [attempt, setAttempt] = useState(0);
  const url = https(src);
  if (!url) return alt || null;
  if (status === "failed") return <Button type="button" variant="ghost" size="sm" onClick={() => { setAttempt(attempt + 1); setStatus("loading"); }}>Retry image · {alt || "Research image"}</Button>;
  const label = alt || "Research image";
  return <Dialog><DialogTrigger asChild>
    <button type="button" className={thumbnail ? "relative size-16 shrink-0 overflow-hidden rounded bg-muted" : "relative my-2 block h-40 w-full max-w-sm overflow-hidden rounded bg-muted"} aria-label={`Enlarge ${label}`}>
      {status === "loading" && <span className="text-xs text-muted-foreground">Loading…</span>}
      <img key={attempt} src={url} alt={label} loading="lazy" decoding="async" referrerPolicy="no-referrer" className="absolute inset-0 size-full object-contain" onLoad={() => setStatus("ready")} onError={() => setStatus("failed")} />
    </button>
  </DialogTrigger><DialogContent aria-describedby={undefined}><DialogTitle>{label}</DialogTitle><img src={url} alt={label} referrerPolicy="no-referrer" className="max-h-[75vh] w-full object-contain" /></DialogContent></Dialog>;
}

export function Products({ data, onDraft }) {
  const [selected, setSelected] = useState([]);
  const toggle = index => setSelected(current => current.includes(index) ? current.filter(value => value !== index) : [...current, index]);
  return <section aria-label={data.title || "Products"} className="space-y-1">
    {data.title && <h4 className="font-semibold">{data.title}</h4>}
    <ul className="divide-y">{data.items.map((item, index) => <li key={index} className="flex items-center gap-3 py-2.5">
      {onDraft && <input type="checkbox" aria-label={"Select " + item.name} checked={selected.includes(index)} onChange={() => toggle(index)} />}
      {https(item.image) && <ResearchImage key={item.image} src={item.image} alt={item.name} thumbnail />}
      <div className="min-w-0 flex-1"><div className="font-medium">{item.name}</div><div className="text-xs text-muted-foreground">{[item.store, item.size, item.unitPrice].filter(Boolean).join(" · ")}</div>
      {https(item.url) && <a href={https(item.url)} rel="noreferrer" target="_blank" className="text-xs underline underline-offset-2">View source<span className="sr-only"> for {item.name}</span></a>}</div>
      {item.price && <span className="self-start font-medium tabular-nums">{item.price}</span>}
    </li>)}</ul>
    {onDraft && selected.length > 0 && <Button size="sm" variant="outline" onClick={() => {
      onDraft("Add to my shopping list:\n" + selected.map(i => "- " + [data.items[i].name, data.items[i].size, data.items[i].store].filter(Boolean).join(" · ")).join("\n"));
      setSelected([]);
    }}>Draft shopping list ({selected.length})</Button>}
  </section>;
}

/** The app's theme, followed while the answer is on screen. */
function useDark() {
  const read = () => document.documentElement.classList.contains("dark");
  const [dark, setDark] = useState(read);
  useEffect(() => {
    const observer = new MutationObserver(() => setDark(read()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return dark;
}

const NAMES = { "fluid-ui": "Interactive answer", svg: "Diagram preview", html: "Page preview" };

/**
 * The sandboxed page itself. What the person ticked and typed in an
 * interactive answer is kept (ADR-0363), and a theme change reaches it without
 * reloading it.
 */
function LiveFrame({ language, code, onFollowUp, onError, onEscape, tall = false }) {
  const frame = useRef(null);
  const [height, setHeight] = useState(240);
  const fluid = language === "fluid-ui";
  const dark = useDark();
  const key = useMemo(() => fluidKey(code), [code]);
  const latest = useRef({ dark, onFollowUp, onError, onEscape });
  latest.current = { dark, onFollowUp, onError, onEscape };
  // A fluid answer is told about the theme; the others are drawn again with it.
  const themed = fluid ? "" : dark;
  const doc = useMemo(() => {
    const now = latest.current.dark;
    // "<" escaped: a saved value must not be able to close the script it sits in.
    const options = JSON.stringify({ dark: now, disabled: false, state: fluid ? readFluidState(ownedLocalStorage, key) : {} }).replace(/</g, "\\u003c");
    const slots = { THEME: now ? "dark" : "light", OPTIONS: options, FILES: "[]", SOURCE: code };
    return templates[fluid ? "fluid" : language].replace(/%%AUTOHAND_(THEME|OPTIONS|FILES|SOURCE)%%/g, (_, name) => slots[name]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, language, fluid, key, themed]);
  const tellTheme = () => frame.current?.contentWindow?.postMessage({ channel: "autohand:fluid-host", dark: latest.current.dark, disabled: false }, "*");
  useEffect(() => { if (fluid) tellTheme(); }, [dark, fluid]);
  useLayoutEffect(() => {
    let ready = false;
    function receive(event) {
      if (!frame.current || event.source !== frame.current.contentWindow || event.origin !== "null") return;
      if (!ready && event.data?.channel === "autohand:preview-ready") {
        ready = true;
        frame.current.contentWindow.postMessage({ preview: doc }, "*");
        return;
      }
      // Keys pressed inside the page never reach the window around it.
      if (event.data === "autohand:artifact-escape") { latest.current.onEscape?.(); return; }
      if (event.data?.channel !== "autohand:fluid-document") return;
      const { type, value } = event.data;
      if (type === "ready") tellTheme();
      if (type === "resize" && Number.isFinite(value)) setHeight(Math.min(800, Math.max(100, value + 4)));
      if (type === "state") saveFluidState(ownedLocalStorage, key, value);
      if (type === "follow-up" && typeof value === "string") latest.current.onFollowUp?.(value.trim().slice(0, 4000));
      if (type === "error") latest.current.onError?.();
    }
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [doc, key]);
  return <iframe key={String(themed)} ref={frame} title={NAMES[language]} sandbox={language === "svg" ? "" : "allow-scripts"} referrerPolicy="no-referrer" loading="lazy" srcDoc={language === "svg" ? doc : undefined} src={language === "svg" ? undefined : "/preview-frame"} className="block w-full rounded border-0" style={{ height: tall ? "min(75vh, 60rem)" : height }} />;
}

function LivePage({ language, code, onDraft }) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState(false);
  const fluid = language === "fluid-ui";
  const [open, setOpen] = useState(fluid);
  const [large, setLarge] = useState(false);
  const name = NAMES[language];
  const frame = { language, code, onFollowUp: (text) => { setDraft(text); setLarge(false); }, onError: () => setError(true) };
  return <section className="space-y-2">
    <div className="flex items-center gap-3">
      <button type="button" aria-expanded={open} className="text-sm font-medium underline-offset-4 hover:underline" onClick={() => setOpen(!open)}>{open ? "▾" : "▸"} {name}</button>
      <Dialog open={large} onOpenChange={setLarge}>
        <DialogTrigger asChild><Button type="button" variant="ghost" size="sm" className="ml-auto h-7 text-muted-foreground" aria-label={`Open larger: ${name}`}><Maximize2 className="size-3.5" />Open larger</Button></DialogTrigger>
        <DialogContent aria-describedby={undefined} className="sm:max-w-5xl"><DialogTitle>{name}</DialogTitle>{large ? <LiveFrame {...frame} onEscape={() => setLarge(false)} tall /> : null}</DialogContent>
      </Dialog>
    </div>
    {/* One at a time: two copies would save over each other. */}
    {open && !large ? <LiveFrame {...frame} /> : null}
    {error && <p role="status" className="text-xs text-muted-foreground">Part of this preview could not be displayed.{onDraft ? <> <button type="button" className="underline underline-offset-2" onClick={() => { onDraft(`The ${name.toLowerCase()} in your last reply has an error. Please fix it and send it again.`); setError(false); }}>Ask for a fixed one</button></> : null}</p>}
    {draft && <div><p>{draft}</p>{onDraft && <Button variant="outline" size="sm" onClick={() => { onDraft(draft); setDraft(""); }}>Use in reply</Button>}</div>}
    <details><summary className="cursor-pointer text-xs text-muted-foreground">View source</summary><pre className="overflow-x-auto whitespace-pre-wrap break-words text-xs">{code}</pre></details>
  </section>;
}

export function richFence({ language, code, open }, streaming, onDraft) {
  if (!["products", "fluid-ui", "html", "svg", "connect", "folder"].includes(language) || code.length > (language === "fluid-ui" ? 32000 : 120000)) return null;
  if (open) return streaming ? <div role="status" className="min-h-16 py-3 text-muted-foreground">Preparing {language === "products" ? "products" : language === "connect" ? "the connection" : language === "folder" ? "the request" : "preview"}…</div> : null;
  if (language === "connect") return <ConnectorRequest key={code} code={code} />;
  if (language === "folder") return <FolderRequest key={code} code={code} />;
  if (language !== "products") return code.trimStart().startsWith("<") ? <LivePage key={code} {...{ language, code, onDraft }} /> : null;
  try {
    const data = JSON.parse(code);
    if (!Array.isArray(data?.items) || !data.items.length || data.items.length > 40 || (data.title != null && typeof data.title !== "string")) return null;
    if (!data.items.every(item => typeof item?.name === "string" && item.name.trim() && ["store","size","price","unitPrice","url","image"].every(key => item[key] == null || typeof item[key] === "string"))) return null;
    return <Products key={code} data={data} onDraft={onDraft} />;
  } catch { return null; }
}
