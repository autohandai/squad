import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { GitBranch, List, ListFilter, Moon, Plus, RefreshCw, Search, Settings2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { SelectItem } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { MemoryChoice } from "./MemoryChoice";
import { MemoryDreams } from "./MemoryDreams";
import { MemoryGraph } from "./MemoryGraph";
import { MemoryInspector } from "./MemoryInspector";
import { MemoryList } from "./MemoryList";
import { MEMORY_KINDS, channelLabel, memberColors, memoryKey } from "@/lib/memory-graph";
import { cn } from "@/lib/utils";
import "./memory.css";
import { Spinner } from "@/components/ui/spinner";

const EMPTY = { records: [], members: [], groups: [], links: [], warnings: [], channels: [], suggestions: [], collected: 0, total: 0, index: {} };
const FILTERS = ['owner', 'scope', 'kind', 'group', 'channel', 'source', 'sharing'];
const NO_FILTERS = Object.fromEntries(FILTERS.map(key => [key, '']));
const SOURCES = { team: 'Saved in Squad', member: 'Member profile', profile: 'MEMORY.md', cli: 'Autohand memory', note: 'Dream notes', artifact: 'Artifacts', folder: 'Markdown folders' };
const READERS = { team: 'Whole team', shared: 'Some members', private: 'One member', project: 'A project' };
const fromAddress = () => {
  const query = new URLSearchParams(window.location.search), one = (key, allowed, fallback) => allowed.includes(query.get(key)) ? query.get(key) : fallback;
  return { filters: Object.fromEntries(FILTERS.map(key => [key, query.get(key) || ''])), query: query.get('q') || '', view: one('view', ['graph', 'list', 'dreams'], 'graph'), grouping: one('by', ['agent', 'channel', 'kind', 'group'], 'agent'), sort: one('sort', ['recent', 'oldest', 'title'], 'recent'), selectedId: query.get('memory') || '' };
};
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;
/** What the squad holds and who reads it, instead of calling it all shared. */
function headline(data) {
  const { counts = {} } = data;
  const parts = [counts.team && `${counts.team} read by everyone`, counts.shared && `${counts.shared} by some members`, counts.project && `${counts.project} in a project`, counts.private && `${counts.private} by one member only`].filter(Boolean);
  return `${plural(data.collected, 'memory', 'memories')}: ${parts.join(', ')}`;
}

/** What to do with the memories chosen in the list. */
function MemorySelection({ records, channels, groups, saving, onAct, onCombine, onClear }) {
  const [tagging, setTagging] = useState(false), [tag, setTag] = useState(''), [forgetting, setForgetting] = useState(false);
  const own = records.filter(record => record.scope === 'member'), removable = records.filter(record => record.editable);
  const same = records.length > 1 && removable.length === records.length && new Set(records.map(record => memoryKey(record.text))).size === 1;
  return <div className="flex flex-wrap items-center gap-2 border-b px-6 py-2 text-xs sm:px-8" role="toolbar" aria-label="Chosen memories">
    <span className="mr-1 font-medium" role="status">{records.length} chosen</span>
    {channels.length ? <MemoryChoice label="Share chosen with a channel" value="" onChange={channelId => channelId && onAct({ action: 'channel', channelId }, own)} className="border-input" ><SelectItem value="__all">Share with…</SelectItem>{channels.map(channel => <SelectItem key={channel.id} value={channel.id}>{channelLabel(channel)}</SelectItem>)}</MemoryChoice> : null}
    <Button variant="ghost" size="sm" disabled={saving || !own.length} onClick={() => onAct({ action: 'private' }, own)}>Keep private</Button>
    <MemoryChoice label="Move chosen to a group" value="" onChange={groupId => onAct({ action: 'group', groupId: groupId === '__ungrouped' ? '' : groupId }, records)} className="border-input"><SelectItem value="__all">Group…</SelectItem><SelectItem value="__ungrouped">No group</SelectItem>{groups.map(group => <SelectItem key={group.id} value={group.id}>{group.name}</SelectItem>)}</MemoryChoice>
    {tagging ? <form className="flex items-center gap-1" onSubmit={event => { event.preventDefault(); onAct({ action: 'tag', tag }, records); setTagging(false); setTag(''); }}><Input aria-label="Tag for chosen memories" autoFocus className="h-8 w-32 text-xs" value={tag} onChange={event => setTag(event.target.value)} /><Button type="submit" size="sm" variant="outline" disabled={!tag.trim() || saving}>Add</Button></form> : <Button variant="ghost" size="sm" onClick={() => setTagging(true)}>Tag</Button>}
    {same ? <Button variant="ghost" size="sm" disabled={saving} onClick={() => onCombine(records)}>Combine</Button> : null}
    <Button variant="ghost" size="sm" className="text-destructive" disabled={saving || !removable.length} title={removable.length ? undefined : 'These are in a member’s profile or files. Change them there.'} onMouseLeave={() => setForgetting(false)} onClick={() => { if (!forgetting) return setForgetting(true); setForgetting(false); onAct({ action: 'forget' }, removable); }}>{forgetting ? `Confirm: forget ${removable.length}` : removable.length < records.length && removable.length ? `Forget ${removable.length} saved in Squad` : 'Forget'}</Button>
    <Button variant="ghost" size="sm" className="ml-auto" onClick={onClear}>Clear</Button>
  </div>;
}

/** Older private lines that read like one channel's work. Sharing them is the person's say (ADR-0368). */
function MemorySuggestion({ suggestion, data, saving, onReview, onShare, onPrivate }) {
  const channel = data.channels.find(item => item.id === suggestion.channelId);
  if (!channel) return null;
  const count = suggestion.ids.length;
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-6 py-2.5 text-sm sm:px-8" data-testid="memory-suggestion">
    <p className="min-w-0 flex-1">{plural(count, 'private memory looks', 'private memories look')} like {channelLabel(channel)}’s work, saved before Squad kept track. <span className="text-muted-foreground">Its members can’t read {count === 1 ? 'it' : 'them'} yet.</span></p>
    <Button variant="ghost" size="sm" onClick={onReview}>Review</Button>
    <Button variant="ghost" size="sm" disabled={saving} onClick={onPrivate}>Keep private</Button>
    <Button variant="outline" size="sm" disabled={saving} onClick={onShare}>Share with {channelLabel(channel)}</Button>
  </div>;
}

export function MemoryPage({ api, navigate, onSettings, renderAvatar, avatarStyle, formatTime = value => value }) {
  const [start] = useState(fromAddress);
  const [data, setData] = useState(EMPTY), [loading, setLoading] = useState(true), [error, setError] = useState('');
  const [query, setQuery] = useState(start.query), [filters, setFilters] = useState(start.filters), [view, setView] = useState(start.view), [grouping, setGrouping] = useState(start.grouping), [sort, setSort] = useState(start.sort), [limit, setLimit] = useState(500), [similarity, setSimilarity] = useState(false);
  const [chosen, setChosen] = useState(() => new Set()), [reviewing, setReviewing] = useState(null), [notice, setNotice] = useState(null);
  const searchRef = useRef(null), [showFilters, setShowFilters] = useState(false);
  const [selectedId, setSelectedId] = useState(start.selectedId), [refresh, setRefresh] = useState(0), [groupName, setGroupName] = useState(''), [addingGroup, setAddingGroup] = useState(false), [addingMemory, setAddingMemory] = useState(false), [note, setNote] = useState(''), [noteScope, setNoteScope] = useState('team'), [noteOwner, setNoteOwner] = useState(''), [noteWorkspace, setNoteWorkspace] = useState(''), [noteChannel, setNoteChannel] = useState(''), [saving, setSaving] = useState(false);
  const deferredQuery = useDeferredValue(query);
  const filterKey = JSON.stringify(filters);
  const reload = useCallback(() => { setRefresh(value => value + 1); }, []);
  useEffect(() => {
    const controller = new AbortController();
    const parameters = new URLSearchParams({ ...Object.fromEntries(Object.entries(filters).filter(([, value]) => value)), query: deferredQuery, similarity: similarity ? '1' : '0', limit: String(limit), ...(view === 'list' ? { sort } : {}) });
    setLoading(true);
    api(`/api/memory?${parameters}`, { signal: controller.signal }).then(result => { if (!controller.signal.aborted) { setData(result); setError(''); } }).catch(failure => { if (!controller.signal.aborted) setError(failure.message); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [api, deferredQuery, filterKey, similarity, refresh, limit, sort, view]);
  useEffect(() => { const timer = setInterval(reload, 15_000); return () => clearInterval(timer); }, [reload]);
  // The address keeps the view, so Back, a reload or a copied link returns to it.
  useEffect(() => {
    const address = new URLSearchParams({ ...Object.fromEntries(Object.entries(filters).filter(([, value]) => value)), ...(query ? { q: query } : {}), ...(view !== 'graph' ? { view } : {}), ...(grouping !== 'agent' ? { by: grouping } : {}), ...(sort !== 'recent' ? { sort } : {}), ...(selectedId ? { memory: selectedId } : {}) }).toString();
    const next = `${window.location.pathname}${address ? `?${address}` : ''}`;
    if (next !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(window.history.state, '', next);
  }, [filterKey, query, view, grouping, sort, selectedId]);
  // "/" searches; Esc closes what is open, innermost first.
  useEffect(() => {
    function key(event) {
      const editing = event.target.closest?.('input, textarea, select, [contenteditable=true], [role=combobox], [role=listbox], [role=dialog]');
      if (event.key === '/' && !editing && !event.metaKey && !event.ctrlKey && !event.altKey) { event.preventDefault(); searchRef.current?.focus(); }
      if (event.key === 'Escape' && !editing && !event.defaultPrevented) { if (selectedId) setSelectedId(''); else if (chosen.size) setChosen(new Set()); else if (reviewing) setReviewing(null); }
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [selectedId, chosen, reviewing]);
  const colors = useMemo(() => memberColors(data.members, data.settings?.colors), [data.members, data.settings?.colors]);
  const shown = useMemo(() => reviewing ? data.records.filter(record => reviewing.ids.includes(record.id)) : data.records, [data.records, reviewing]);
  const filtered = Boolean(query || Object.values(filters).some(Boolean));
  const picked = useMemo(() => data.records.filter(record => chosen.has(record.id)), [data.records, chosen]);
  function choose(ids, on) { setChosen(current => { const next = new Set(current); for (const id of ids) if (on) next.add(id); else next.delete(id); return next; }); }
  async function many(body, records) {
    setSaving(true); setError('');
    try {
      const result = await api('/api/memory/bulk', { method: 'POST', body: JSON.stringify({ ...body, ids: records.map(record => record.id) }) });
      if (body.action === 'forget') setNotice({ text: `Forgot ${plural(result.done.length, 'memory', 'memories')}.`, undo: result.done });
      else if (result.refused.length) setNotice({ text: `${plural(result.refused.length, 'memory was', 'memories were')} not changed: ${result.refused[0].reason}` });
      else setNotice(null);
      setChosen(new Set()); setReviewing(null); reload();
    } catch (failure) { setError(failure.message); } finally { setSaving(false); }
  }
  async function putBack(ids) {
    setSaving(true);
    let back = 0, problem = '';
    for (const id of ids) { try { await api(`/api/memory/forgotten/${encodeURIComponent(id)}`, { method: 'POST', body: '{}' }); back++; } catch (failure) { problem = failure.message; } }
    setNotice(problem ? { text: `${back ? `${back} put back. ` : ''}${problem}` } : { text: ids.length === 1 ? 'It is back.' : 'They are back.' });
    setSaving(false); reload();
  }
  const selected = data.records.find(record => record.id === selectedId);
  function filter(key, value) { setFilters(current => ({ ...current, [key]: value })); }
  // A memory needs one keeper; for a channel it is the first member there.
  const channelKeeper = data.members.find(member => member.id === data.channels?.find(channel => channel.id === noteChannel)?.memberIds.find(id => data.members.some(item => item.id === id)));
  async function mutate(path, method, body, done) {
    setSaving(true); setError('');
    try { const result = await api(path, { method, ...(body ? { body: JSON.stringify(body) } : {}) }); done?.(result); reload(); }
    catch (failure) { setError(failure.message); }
    finally { setSaving(false); }
  }
  return <div className="memory-page flex h-[100dvh] min-h-[650px] flex-col bg-background pt-[var(--app-titlebar-height,0px)]" data-testid="memory-page">
    <header className="flex flex-wrap items-center gap-x-5 gap-y-3 px-6 pb-5 pt-7 sm:px-8">
      <div className="min-w-0 flex-1"><h1 className="text-lg font-semibold tracking-tight">Collective memory</h1><p className="mt-1 text-xs text-muted-foreground">{data.collected ? headline(data) : 'What your squad knows, where it came from, and who can read it.'}</p></div>
      <Button variant="ghost" size="icon-sm" aria-label="Memory settings" onClick={onSettings}><Settings2 className="size-4" /></Button>
      <Button variant="ghost" size="icon-sm" aria-label="Refresh memories" disabled={loading} onClick={reload}><RefreshCw className={cn('size-4', loading && 'animate-spin')} /></Button>
      <Button variant="outline" size="sm" aria-label="Add memory" onClick={() => setAddingMemory(value => !value)}><Plus className="size-3.5" /><span className="hidden sm:inline">Add memory</span></Button>
    </header>
    {view === 'dreams' ? null : <div className="flex flex-wrap items-center gap-2 px-6 pb-4 sm:px-8">
      <div className="relative mr-auto min-w-48 flex-1 sm:max-w-md"><Search className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" /><Input ref={searchRef} aria-label="Search collective memory" placeholder="Search what your squad knows…" className="h-9 pl-8 text-sm" value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') { if (query) setQuery(''); else event.currentTarget.blur(); } }} /></div>
      <Button variant="ghost" size="icon" className="min-[781px]:hidden" aria-label={showFilters ? 'Hide filters' : 'Show filters'} aria-expanded={showFilters} onClick={() => setShowFilters(value => !value)}><ListFilter className="size-4" /></Button>
      <div className={cn('flex flex-wrap items-center gap-2 max-[780px]:w-full', !showFilters && 'max-[780px]:hidden')}>
      <MemoryChoice label="Filter by member" value={filters.owner} onChange={value => filter('owner', value)}><SelectItem value="__all">All members</SelectItem>{data.members.map(member => <SelectItem key={member.id} value={member.id}>{member.name}</SelectItem>)}</MemoryChoice>
      <MemoryChoice label="Filter by kind" value={filters.kind} onChange={value => filter('kind', value)}><SelectItem value="__all">All kinds</SelectItem>{MEMORY_KINDS.map(kind => <SelectItem key={kind} value={kind} className="capitalize">{kind}</SelectItem>)}</MemoryChoice>
      <MemoryChoice label="Filter by who reads it" value={filters.sharing} onChange={value => filter('sharing', value)}><SelectItem value="__all">Read by anyone</SelectItem>{Object.entries(READERS).map(([id, name]) => <SelectItem key={id} value={id}>{name}</SelectItem>)}</MemoryChoice>
      <MemoryChoice label="Filter by source" value={filters.source} onChange={value => filter('source', value)}><SelectItem value="__all">All sources</SelectItem>{Object.entries(SOURCES).filter(([id]) => data.counts?.sources?.[id] || filters.source === id).map(([id, name]) => <SelectItem key={id} value={id}>{name}</SelectItem>)}</MemoryChoice>
      <MemoryChoice label="Filter by channel" value={filters.channel} onChange={value => filter('channel', value)} className="min-[781px]:hidden"><SelectItem value="__all">All channels</SelectItem>{(data.channels || []).map(channel => <SelectItem key={channel.id} value={channel.id}>{channelLabel(channel)}</SelectItem>)}</MemoryChoice>
      <MemoryChoice label="Filter by group" value={filters.group} onChange={value => filter('group', value)} className="min-[781px]:hidden"><SelectItem value="__all">All groups</SelectItem><SelectItem value="__ungrouped">Ungrouped</SelectItem>{data.groups.map(group => <SelectItem key={group.id} value={group.id}>{group.name}</SelectItem>)}</MemoryChoice>
      <Button variant="ghost" size="sm" className="h-8 text-xs min-[781px]:hidden" onClick={() => setAddingGroup(value => !value)}>New group</Button>
      </div>
      {filtered ? <Button variant="ghost" size="sm" className="h-8 text-xs" aria-label="Clear every filter" onClick={() => { setQuery(''); setFilters(NO_FILTERS); }}><X className="size-3" />Clear</Button> : null}
    </div>}
    {addingGroup ? <form className="flex items-center gap-3 border-t px-6 py-3 sm:px-8" onSubmit={event => { event.preventDefault(); mutate('/api/memory/groups', 'POST', { name: groupName }, result => { setGroupName(''); setAddingGroup(false); filter('group', result.id); }); }}><Input aria-label="New group name" placeholder="Name this memory group" className="h-8 max-w-sm text-xs" value={groupName} onChange={event => setGroupName(event.target.value)} autoFocus /><Button type="submit" variant="outline" size="sm" disabled={saving || !groupName.trim()}>Create</Button><Button variant="ghost" size="sm" onClick={() => setAddingGroup(false)}>Cancel</Button></form> : null}
    {addingMemory ? <form className="grid gap-3 border-t px-6 py-4 sm:px-8" onSubmit={event => { event.preventDefault(); mutate('/api/memory', 'POST', { text: note, scope: noteScope === 'channel' ? 'member' : noteScope, memberId: noteScope === 'channel' ? channelKeeper?.id : noteOwner, workspace: noteWorkspace, ...(noteScope === 'channel' ? { channelId: noteChannel } : {}), ...(filters.group && filters.group !== '__ungrouped' ? { groupId: filters.group } : {}) }, result => { setNote(''); setAddingMemory(false); setSelectedId(result.id); }); }}>
      <Textarea aria-label="New memory" placeholder="A durable fact, decision, or preference worth keeping." value={note} maxLength={500} onChange={event => setNote(event.target.value)} className="min-h-20 text-sm" />
      <div className="flex flex-wrap items-center gap-3"><MemoryChoice label="New memory scope" value={noteScope} onChange={setNoteScope} className="border-input"><SelectItem value="team">Whole team</SelectItem><SelectItem value="channel">A channel or group</SelectItem><SelectItem value="member">One member</SelectItem><SelectItem value="project">Project</SelectItem></MemoryChoice>
        {noteScope === 'member' ? <MemoryChoice label="New memory owner" value={noteOwner} onChange={setNoteOwner} className="border-input"><SelectItem value="__all">Choose a member</SelectItem>{data.members.map(member => <SelectItem key={member.id} value={member.id}>{member.name}</SelectItem>)}</MemoryChoice> : null}
        {noteScope === 'channel' ? <MemoryChoice label="New memory channel" value={noteChannel} onChange={setNoteChannel} className="border-input"><SelectItem value="__all">Choose a channel</SelectItem>{(data.channels || []).filter(channel => channel.memberIds.length).map(channel => <SelectItem key={channel.id} value={channel.id}>{channelLabel(channel)}</SelectItem>)}</MemoryChoice> : null}
        {noteScope === 'project' ? <Input aria-label="Memory project folder" placeholder="Full project folder path" className="h-8 max-w-sm text-xs" value={noteWorkspace} onChange={event => setNoteWorkspace(event.target.value)} /> : null}
        <Button type="submit" size="sm" disabled={saving || !note.trim() || (noteScope === 'member' && !noteOwner) || (noteScope === 'channel' && !channelKeeper) || (noteScope === 'project' && !noteWorkspace.trim())}>{saving ? 'Saving…' : 'Save memory'}</Button><Button variant="ghost" size="sm" type="button" onClick={() => setAddingMemory(false)}>Cancel</Button>{noteScope === 'channel' && channelKeeper ? <span className="text-xs text-muted-foreground">{channelKeeper.name} keeps it, and everyone in {channelLabel(data.channels.find(channel => channel.id === noteChannel))} reads it.</span> : null}</div>
    </form> : null}
    {error ? <p role="alert" className="px-8 pb-3 text-sm text-destructive">{error}<Button variant="ghost" size="sm" onClick={reload}>Retry</Button></p> : null}
    {notice ? <p role="status" className="flex items-center gap-2 px-6 pb-3 text-sm sm:px-8" data-testid="memory-notice">{notice.text}{notice.undo?.length ? <Button variant="outline" size="sm" disabled={saving} onClick={() => putBack(notice.undo)}>Undo</Button> : null}<Button variant="ghost" size="icon-sm" aria-label="Dismiss" onClick={() => setNotice(null)}><X className="size-3.5" /></Button></p> : null}
    <div className="flex flex-wrap items-center gap-4 border-y px-6 sm:px-8">
      <div className="flex gap-5" role="tablist" aria-label="Memory view">{[['graph', GitBranch, 'Graph'], ['list', List, 'List'], ['dreams', Moon, 'Dreaming']].map(([id, Icon, name]) => <button key={id} role="tab" aria-selected={view === id} className={cn('flex items-center gap-2 border-b-2 py-3 text-xs', view === id ? 'border-foreground text-foreground' : 'border-transparent text-muted-foreground')} onClick={() => setView(id)}><Icon className="size-3.5" />{name}</button>)}</div>
      {view === 'graph' ? <><span className="ml-auto hidden text-xs text-muted-foreground sm:block">Group by</span><MemoryChoice label="Group graph by" value={grouping} onChange={setGrouping}><SelectItem value="agent">Member</SelectItem><SelectItem value="channel">Channel</SelectItem><SelectItem value="kind">Kind</SelectItem><SelectItem value="group">Group</SelectItem></MemoryChoice><label className="flex items-center gap-2 text-xs text-muted-foreground"><Switch aria-label="Show text similarity" checked={similarity} onCheckedChange={setSimilarity} />Text similarity</label></> : view === 'list' ? <MemoryChoice label="Sort memories" value={sort} onChange={value => setSort(value || 'recent')} className="ml-auto"><SelectItem value="recent">Newest first</SelectItem><SelectItem value="oldest">Oldest first</SelectItem><SelectItem value="title">By title</SelectItem></MemoryChoice> : null}
    </div>
    {data.warnings.length || (!loading && data.index.available === false) ? <details className="border-b px-8 py-2 text-xs text-muted-foreground"><summary className="cursor-pointer">{data.warnings.length ? `${data.warnings.length} source ${data.warnings.length === 1 ? 'warning' : 'warnings'}` : 'Search index unavailable · keyword search still works'}</summary>{data.warnings.map((warning, index) => <p className="mt-2 select-text" key={index}>{warning.message}</p>)}{data.index.error ? <p className="mt-2">{data.index.error}</p> : null}</details> : null}
    {view === 'dreams' ? <MemoryDreams api={api} members={data.members} settings={data.settings} formatTime={formatTime} onSettings={onSettings} onChanged={reload} renderAvatar={renderAvatar} /> : <>
    {reviewing ? <div className="flex flex-wrap items-center gap-3 border-b px-6 py-2.5 text-sm sm:px-8"><p className="flex-1">Reviewing {plural(shown.length, 'memory', 'memories')} for {channelLabel(data.channels.find(channel => channel.id === reviewing.channelId))}. Untick any that should stay private.</p><Button variant="ghost" size="sm" onClick={() => { setReviewing(null); setChosen(new Set()); }}>Done</Button></div>
      : !filtered && !chosen.size && data.suggestions?.[0] ? <MemorySuggestion suggestion={data.suggestions[0]} data={data} saving={saving} onReview={() => { setView('list'); setReviewing(data.suggestions[0]); setChosen(new Set(data.suggestions[0].ids)); }} onShare={() => many({ action: 'channel', channelId: data.suggestions[0].channelId }, data.suggestions[0].ids.map(id => ({ id })))} onPrivate={() => many({ action: 'private' }, data.suggestions[0].ids.map(id => ({ id })))} /> : null}
    {picked.length && view === 'list' ? <MemorySelection records={picked} channels={data.channels || []} groups={data.groups} saving={saving} onAct={many} onCombine={records => mutate('/api/memory/combine', 'POST', { ids: records.map(record => record.id) }, () => setChosen(new Set()))} onClear={() => setChosen(new Set())} /> : null}
    <div className={cn('memory-workspace grid min-h-0 flex-1 grid-cols-[174px_minmax(0,1fr)]', selected && 'memory-has-detail')}>
      <nav className="memory-groups overflow-y-auto border-r p-4" aria-label="Memory groups">
        <p className="mb-3 px-2 text-xs font-medium text-muted-foreground">Library</p>
        <button className={cn('flex w-full items-center gap-2 py-2 pl-2 text-left text-xs', !filters.group && !filters.channel && 'font-semibold')} aria-current={!filters.group && !filters.channel ? 'true' : undefined} onClick={() => setFilters(current => ({ ...current, group: '', channel: '' }))}>All memories<span className="ml-auto text-muted-foreground">{data.collected}</span></button>
        <button className={cn('flex w-full items-center gap-2 py-2 pl-2 text-left text-xs text-muted-foreground', filters.group === '__ungrouped' && 'font-semibold text-foreground')} onClick={() => filter('group', '__ungrouped')}>Ungrouped</button>
        {(data.channels || []).some(channel => data.counts?.channels?.[channel.id]) || filters.channel ? <><div className="my-3 border-t" /><p className="mb-2 px-2 text-xs font-medium text-muted-foreground">Channels</p>
        {data.channels.filter(channel => data.counts?.channels?.[channel.id] || filters.channel === channel.id).map(channel => <button key={channel.id} className={cn('flex w-full items-center gap-2 py-2 pl-2 text-left text-xs', filters.channel === channel.id ? 'font-semibold' : 'text-muted-foreground')} aria-current={filters.channel === channel.id ? 'true' : undefined} onClick={() => filter('channel', filters.channel === channel.id ? '' : channel.id)}><span className="truncate">{channelLabel(channel)}</span><span className="ml-auto text-muted-foreground">{data.counts?.channels?.[channel.id] || 0}</span></button>)}</> : null}
        <div className="my-3 border-t" /><p className="mb-2 px-2 text-xs font-medium text-muted-foreground">Groups</p>
        {data.groups.map(group => <button key={group.id} className={cn('flex w-full items-center gap-2 py-2 pl-2 text-left text-xs', filters.group === group.id ? 'font-semibold' : 'text-muted-foreground')} aria-current={filters.group === group.id ? 'true' : undefined} onClick={() => filter('group', group.id)}><span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: group.color }} /><span className="truncate">{group.name}</span></button>)}
        <Button variant="ghost" size="sm" className="mt-2 h-7 w-full justify-start px-2 text-xs text-muted-foreground" onClick={() => setAddingGroup(value => !value)}><Plus className="size-3" />New group</Button>
        {filters.group && data.groups.some(group => group.id === filters.group) ? <details className="mt-4 px-2 text-xs text-muted-foreground"><summary className="cursor-pointer">Manage group</summary><form className="mt-3 grid gap-2" onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget); mutate('/api/memory/groups', 'POST', { id: filters.group, name: form.get('name'), color: form.get('color') }); }} key={filters.group}><Input name="name" aria-label="Rename group" defaultValue={data.groups.find(group => group.id === filters.group).name} className="h-8 text-xs" /><label className="flex items-center justify-between">Color<input type="color" aria-label="Group color" name="color" defaultValue={data.groups.find(group => group.id === filters.group).color} className="size-6 cursor-pointer border-0 bg-transparent" /></label><Button variant="ghost" size="sm" type="submit" disabled={saving} className="h-7 px-0 text-xs">Save group</Button><Button variant="ghost" size="sm" className="h-7 px-0 text-xs" disabled={saving} onClick={() => mutate(`/api/memory/groups/${filters.group}`, 'DELETE', undefined, () => filter('group', ''))}>Remove group · keep memories</Button></form></details> : null}
      </nav>
      <div className="relative flex min-h-0 min-w-0 flex-col">
        {shown.length ? view === 'graph' ? <MemoryGraph records={shown} members={data.members} groups={data.groups} channels={data.channels} avatarStyle={avatarStyle} grouping={grouping} colors={colors} links={data.links} selectedId={selectedId} onSelect={setSelectedId} /> : <MemoryList records={shown} members={data.members} channels={data.channels || []} colors={colors} query={deferredQuery} sort={sort} selectedId={selectedId} onSelect={setSelectedId} chosen={chosen} onChoose={choose} renderAvatar={renderAvatar} /> : <div className="flex flex-1 flex-col items-center justify-center px-8 py-16 text-center"><GitBranch className="mb-5 size-7 text-muted-foreground/50" /><h2 className="text-sm font-medium">{loading ? 'Collecting memories…' : filtered ? 'No memories match this view' : 'Your squad’s knowledge starts here'}</h2><p className="mt-2 max-w-xs text-xs leading-relaxed text-muted-foreground">{query ? `Nothing found for “${query}”. Try fewer words or clear the filters.` : filters.channel ? 'Nothing was learnt here yet. What its members remember while they work in it appears here, and they all read it.' : filtered ? 'No memory has all of these. Clear a filter to see more.' : 'Ask a member to remember something, add a memory, or choose a Markdown folder in Settings.'}</p>{filtered ? <Button variant="ghost" size="sm" className="mt-3 text-xs" onClick={() => { setQuery(''); setFilters(NO_FILTERS); }}>Clear filters</Button> : <Button variant="ghost" size="sm" className="mt-3 text-xs" onClick={onSettings}>Choose collection sources</Button>}</div>}
        {loading && data.records.length ? <span role="status" className="absolute left-5 top-3 flex items-center gap-1.5 bg-background/90 text-[11px] text-muted-foreground"><Spinner className="size-3" aria-hidden="true" />Updating…</span> : null}
      </div>
      {selected ? <MemoryInspector key={selected.id} record={selected} data={data} api={api} onChanged={reload} onForgotten={ids => setNotice({ text: 'Memory forgotten.', undo: ids })} colors={colors} renderAvatar={renderAvatar} onSelect={setSelectedId} onClose={() => setSelectedId('')} navigate={navigate} /> : null}
    </div>
    <footer className="flex min-h-10 flex-wrap items-center gap-x-5 gap-y-1 border-t px-6 py-2 text-xs text-muted-foreground sm:px-8"><span>{shown.length} of {data.total} in view</span>{data.hasMore ? <Button variant="ghost" size="sm" className="h-7 px-0 text-xs" disabled={loading} onClick={() => setLimit(value => value + 500)}>Show {Math.min(500, data.total - data.records.length)} more</Button> : null}{data.capacity && data.capacity.used >= data.capacity.limit * 0.8 ? <span className="text-foreground">{data.capacity.used} of {data.capacity.limit} saved in Squad. Forget or combine some to make room.</span> : null}{view === 'graph' ? <><span className="ml-auto flex items-center gap-2"><span className="w-5 border-t border-current" />{grouping === 'agent' ? 'Shared, or a saved connection' : 'Saved connection'}</span>{similarity ? <span className="flex items-center gap-2"><span className="w-5 border-t border-dashed border-current" />Computed similarity</span> : null}</> : null}<span className={view === 'graph' ? '' : 'ml-auto'}>{data.index.available ? 'TurboVec · local' : 'Local memories'}</span></footer></>}
  </div>;
}
