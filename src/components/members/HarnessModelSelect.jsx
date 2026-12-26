import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/** "Sign in with `opencode auth login`" with the command set as code. */
const withCode = (text) => String(text).split('`').map((part, index) => index % 2 ? <code key={index} className="rounded bg-muted px-1 py-0.5">{part}</code> : part);

/** A catalog belongs to an engine/provider/workspace, never another row. */
export function HarnessModelSelect({ api, harness = 'autohand', provider = '', account = '', executablePath = '', workspace = '', value = '', onChange, label = 'Model', allowDefault = true, disabled = false, compact = false }) {
  const [state, setState] = useState({ status: 'loading', models: [] });
  const [refresh, setRefresh] = useState(0);
  const [custom, setCustom] = useState(false);
  const toCustom = useRef(false);
  const trigger = useRef(null);
  const key = JSON.stringify([harness, account, provider, executablePath, workspace]);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setCustom(false); setState(current => ({ status: 'loading', models: current.key === key ? current.models : [], key }));
    const params = new URLSearchParams({ id: harness, ...(account ? { account } : {}), ...(provider ? { provider } : {}), ...(executablePath ? { executablePath } : {}), ...(workspace ? { workspace } : {}), ...(refresh ? { refresh: '1' } : {}) });
    api(`/api/harnesses/models?${params}`, { signal: controller.signal }).then(data => { if (active) setState({ ...data, key, status: 'ready' }); }).catch(error => { if (active) setState(current => ({ ...current, key, status: 'error', detail: error.message })); });
    return () => { active = false; controller.abort(); };
  }, [api, key, refresh]);
  // A parent can change the engine before the loading effect runs. Never
  // render the previous engine's list during that intermediate render.
  const catalog = state.key === key ? state : { status: 'loading', models: [] };
  const customInput = custom && state.key === key;
  const known = catalog.models.some(model => model.id === value);
  const engineManaged = catalog.status === 'ready' && catalog.modelSelection === false;
  // Compact (the chat header's engine menu): one small picker showing the
  // model's name only; refresh lives in the list. An engine that chooses its
  // own model shows that instead of a control nobody can use. A list that
  // could not be read is a different thing (ADR-0355): the picker stays
  // usable and one line under it says why.
  if (compact) {
    const failed = catalog.status === 'error';
    const reason = failed ? 'Couldn’t list models. It will use its default.' : catalog.unlisted || catalog.stale ? catalog.reason || catalog.detail || '' : '';
    if (engineManaged && !value) return <p className="flex h-9 items-center px-3 text-xs text-muted-foreground" aria-label={label} role="note">Chooses its own model</p>;
    const current = catalog.models.find(model => model.id === value);
    const defaultLabel = `Engine default${catalog.defaultModel ? ` · ${catalog.defaultModel}` : ''}`;
    const shown = customInput ? 'Custom model ID…' : value ? current?.label || value : catalog.status === 'loading' ? 'Loading…' : allowDefault ? defaultLabel : 'Choose a model';
    return <div className="grid min-w-0 gap-1">
      <Select value={customInput ? '__custom' : value || (allowDefault ? '__default' : '')} disabled={disabled || catalog.status === 'loading'} onValueChange={next => {
        if (next === '__refresh') { setRefresh(currentValue => currentValue + 1); return; }
        if (next === '__custom') { toCustom.current = true; setCustom(true); return; }
        setCustom(false); onChange(next === '__default' ? '' : next);
      }}>
        <SelectTrigger ref={trigger} aria-label={label} title={current ? current.id : undefined} className="h-8 w-full min-w-0 text-xs">
          {/* Always SelectValue: Radix places the open list by it. With a plain span
              here the list opened below the window, where nobody could click it. Always
              with its own text too: Radix otherwise portals the option's text into the
              same node, and swapping between the two loses focus (ADR-0355). */}
          <SelectValue><span className="truncate">{shown}</span></SelectValue>
        </SelectTrigger>
        <SelectContent onCloseAutoFocus={event => { if (!toCustom.current) return; toCustom.current = false; event.preventDefault(); }}>
          {allowDefault ? <SelectItem value="__default">{defaultLabel}</SelectItem> : null}
          {catalog.models.map(model => <SelectItem key={model.id} value={model.id}>{model.label}{model.label !== model.id ? <span className="text-muted-foreground"> · {model.id}</span> : null}</SelectItem>)}
          {value && !known ? <SelectItem value={value}>{value} · saved ID</SelectItem> : null}
          <SelectItem value="__custom">Custom model ID…</SelectItem>
          <SelectItem value="__refresh">Refresh model list</SelectItem>
        </SelectContent>
      </Select>
      {/* Compact choices save at once, so an ID is committed when typed, not per
          key; then the field folds back into the picker, which shows the ID. */}
      {customInput ? <Input autoFocus key={value} aria-label={`Custom ${label.toLowerCase()} ID`} className="h-8 text-xs" defaultValue={value} onBlur={event => { const next = event.target.value.trim(); setCustom(false); if (next !== value) onChange(next); }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); trigger.current?.focus(); } }} placeholder="Exact model ID, then Enter" /> : null}
      {reason ? <p className="text-xs text-muted-foreground" title={catalog.detail || undefined}>{withCode(reason)}</p> : null}
    </div>;
  }
  return <div className="grid gap-2">
    <div className="flex items-center gap-2">
      <Select value={customInput ? '__custom' : value || (allowDefault ? '__default' : '')} disabled={disabled || catalog.status === 'loading' || engineManaged} onValueChange={next => {
        if (next === '__custom') { setCustom(true); return; }
        setCustom(false); onChange(next === '__default' ? '' : next);
      }}>
        <SelectTrigger aria-label={label} className="h-10 w-full"><SelectValue placeholder={catalog.status === 'loading' ? 'Loading models…' : allowDefault ? 'Engine default' : 'Choose a model'} /></SelectTrigger>
        <SelectContent>
          {allowDefault ? <SelectItem value="__default">Engine default{catalog.defaultModel ? ` · ${catalog.defaultModel}` : ''}</SelectItem> : null}
          {catalog.models.map(model => <SelectItem key={model.id} value={model.id}>{model.label}{model.label !== model.id ? ` · ${model.id}` : ''}</SelectItem>)}
          {value && !known ? <SelectItem value={value}>{value} · saved ID</SelectItem> : null}
          <SelectItem value="__custom">Custom model ID…</SelectItem>
        </SelectContent>
      </Select>
      <Button type="button" variant="ghost" size="icon-sm" aria-label={`Refresh ${label.toLowerCase()} list`} disabled={disabled || catalog.status === 'loading'} onClick={() => setRefresh(current => current + 1)}><RefreshCw className="size-3.5" /></Button>
    </div>
    {customInput ? <Input aria-label={`Custom ${label.toLowerCase()} ID`} value={value} onChange={event => onChange(event.target.value)} placeholder="Exact model ID" /> : null}
    {catalog.reason || catalog.detail ? <p className="text-xs text-muted-foreground" title={catalog.reason ? catalog.detail : undefined} role={catalog.status === 'error' ? 'alert' : undefined}>{withCode(catalog.reason || catalog.detail)}</p> : null}
    {engineManaged ? <p className="text-xs text-muted-foreground">This engine manages its own model; it did not report selectable models.</p> : catalog.status === 'ready' && !catalog.models.length && !catalog.reason && !catalog.detail ? <p className="text-xs text-muted-foreground">No models reported. Use the engine default, refresh, or enter a custom ID.</p> : null}
    {value && !known && catalog.status === 'ready' ? <p className="text-xs text-muted-foreground">The saved ID is not in the current list. It will be kept until you change it.</p> : null}
  </div>;
}
