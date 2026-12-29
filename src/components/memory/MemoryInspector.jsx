import { useEffect, useState } from "react";
import { memoryAuthor } from "@/lib/dreaming";
import { ArrowUpRight, Lock, Pin, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { SelectItem } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { SaveStatus } from "@/components/ui/loading";
import { MEMORY_KINDS, channelLabel, channelOf, memoryKey, memoryReaders, scopeLabel } from "@/lib/memory-graph";
import { cn } from "@/lib/utils";
import { MemoryChoice, when } from "./MemoryChoice";

/** Everyone who can read this memory and why, and the two ways to change it: a channel, or one member (ADR-0368). */
function MemoryReaders({ record, data, act, pending, post, navigate, renderAvatar }) {
  if (record.scope === 'team') return <section className="mt-6 border-t pt-5" aria-label="Who can read this"><h3 className="text-xs font-medium">Who can read this</h3><p className="mt-2 text-sm">Every member.</p></section>;
  const names = new Map(data.members.map(member => [member.id, member]));
  const owner = names.get(record.ownerId)?.name || 'its member';
  const readers = memoryReaders(record).map(id => names.get(id)).filter(Boolean);
  const channels = data.channels || [], open = record.workReaders?.length ? channelOf(record) : '';
  const room = channels.find(channel => channel.id === open);
  const learnt = channels.find(channel => channel.id === record.origin?.channelId);
  const isOpen = channel => (record.channels || []).includes(channel.id) || (record.scope === 'member' && record.origin?.channelId === channel.id && !record.keepPrivate && data.settings?.shareWork !== false);
  const share = body => post(`/api/memory/${encodeURIComponent(record.id)}/share`, body);
  const sentence = record.scope === 'project' ? 'Members working in its project folder.'
    : room ? `${owner}, and the other members of ${channelLabel(room)}.`
    : readers.length ? `${owner} and ${readers.map(member => member.name).join(', ')}.`
    : record.dreamReaders?.length ? `${owner}. Your other members can look it up when you message them from this computer, because ${owner} shares its dreams.`
    : `Only ${owner}.`;
  return <section className="mt-6 border-t pt-5" aria-label="Who can read this">
    <h3 className="text-xs font-medium">Who can read this</h3>
    <p className="mt-2 text-sm leading-relaxed" data-testid="memory-readers">{sentence}</p>
    {readers.length ? <div className="mt-3 flex flex-wrap gap-1.5" aria-hidden="true">{readers.slice(0, 12).map(member => <span key={member.id} title={member.name}>{renderAvatar?.(member, 'size-6')}</span>)}{readers.length > 12 ? <span className="self-center text-xs text-muted-foreground">+{readers.length - 12}</span> : null}</div> : null}
    {learnt ? <p className="mt-3 text-xs text-muted-foreground">Learnt in <button type="button" className="text-foreground underline-offset-4 hover:underline" onClick={() => navigate(`/channels/${encodeURIComponent(learnt.id)}`)}>{channelLabel(learnt)}</button>. Whoever is in it now can read it{record.keepPrivate ? ', but you kept it private' : data.settings?.shareWork === false ? ', but sharing work is off in Memory settings' : ''}.</p> : null}
    {record.scope === 'member' && !record.keepPrivate && (readers.length || record.dreamReaders?.length || learnt) ? <Button variant="ghost" size="sm" className="-ml-2 mt-2 h-7 gap-1.5 px-2 text-xs" disabled={pending} onClick={() => act(() => post('/api/memory/bulk', { ids: [record.id], action: 'private' }))}><Lock className="size-3" />Keep private to {owner}</Button> : null}
    {channels.length ? <details className="mt-3" open={!readers.length && !learnt}><summary className="cursor-pointer text-xs">Share with a channel or group</summary><div className="mt-1">{channels.map(channel => <label key={channel.id} className="flex items-center justify-between gap-4 border-b py-2.5 text-xs"><span className="min-w-0"><span className="block truncate">{channelLabel(channel)}</span><span className="text-muted-foreground">{channel.memberIds.length} {channel.memberIds.length === 1 ? 'member' : 'members'}</span></span><Switch aria-label={`Share with ${channelLabel(channel)}`} disabled={pending} checked={isOpen(channel)} onCheckedChange={checked => act(() => share({ channelId: channel.id, revoke: !checked }))} /></label>)}</div></details> : null}
    <details className="mt-3"><summary className="cursor-pointer text-xs">Share with one member</summary><div className="mt-1">{data.members.filter(member => member.id !== record.ownerId).map(member => <label key={member.id} className="flex items-center justify-between gap-4 border-b py-2.5 text-xs">{member.name}<Switch aria-label={`Share with ${member.name}`} disabled={pending} checked={(record.sharedWith || []).includes(member.id)} onCheckedChange={checked => act(() => share({ memberId: member.id, revoke: !checked }))} /></label>)}</div></details>
  </section>;
}

export function MemoryInspector({ record, data, api, onChanged, onSelect, onClose, onForgotten, navigate, colors, renderAvatar }) {
  const [draft, setDraft] = useState({ title: record.title, kind: record.kind, groupId: record.groupId || '', tags: record.tags.join(', '), text: record.text });
  const [touched, setTouched] = useState({}), [baseText, setBaseText] = useState(record.text);
  const [editText, setEditText] = useState(false), [pending, setPending] = useState(false), [error, setError] = useState(''), [saved, setSaved] = useState(false), [forgetting, setForgetting] = useState(false);
  const [target, setTarget] = useState(''), [relation, setRelation] = useState('references'), [evidence, setEvidence] = useState('');
  const owner = data.members.find(member => member.id === record.ownerId);
  const links = data.links.filter(link => link.from === record.id || link.to === record.id);
  const copies = data.records.filter(item => item.id !== record.id && memoryKey(item.text) === memoryKey(record.text));
  const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body) });
  const changed = Object.keys(touched).length > 0;
  const recordVersion = JSON.stringify([record.title, record.kind, record.groupId, record.tags, record.text]);
  useEffect(() => {
    if (!Object.keys(touched).length) { setDraft({ title: record.title, kind: record.kind, groupId: record.groupId || '', tags: record.tags.join(', '), text: record.text }); setBaseText(record.text); }
  }, [recordVersion]);
  function change(field, value) { setSaved(false); setTouched(current => ({ ...current, [field]: true })); setDraft(current => ({ ...current, [field]: value })); }
  async function act(operation) {
    setError(''); setPending(true); setSaved(false);
    try { await operation(); await onChanged(); return true; }
    catch (failure) { setError(failure.message); return false; }
    finally { setPending(false); }
  }
  async function save() {
    if (await act(async () => {
      if (touched.text && record.editable) await api(`/api/memory/${encodeURIComponent(record.id)}`, { method: 'PATCH', body: JSON.stringify({ text: draft.text, expectedText: baseText }) });
      const values = { title: draft.title, kind: draft.kind, groupId: draft.groupId, tags: draft.tags.split(',').map(tag => tag.trim()).filter(Boolean) };
      const patch = Object.fromEntries(Object.entries(values).filter(([field]) => touched[field]));
      if (Object.keys(patch).length) await api(`/api/memory/${encodeURIComponent(record.id)}/metadata`, { method: 'PATCH', body: JSON.stringify(patch) });
    })) { setSaved(true); setEditText(false); setTouched({}); setBaseText(draft.text); }
  }
  return <aside className="memory-inspector min-h-0 overflow-y-auto border-l bg-background p-5" aria-label="Memory details">
    <div className="mb-5 flex items-center justify-between"><span className="text-xs font-medium text-muted-foreground">Memory details</span><Button variant="ghost" size="icon-sm" aria-label="Close memory details" onClick={onClose}><X className="size-4" /></Button></div>
    <div className="mb-4 flex items-center gap-2 text-xs text-muted-foreground">{owner && renderAvatar ? renderAvatar(owner, 'size-5') : <span className="size-2 rounded-full" style={{ backgroundColor: colors[record.ownerId] }} />}{owner?.name || record.authorName || 'Whole team'}<span>·</span>{scopeLabel(record, data.channels)}</div>
    <h2 className="select-text text-base font-semibold leading-snug">{record.title}</h2>
    {editText ? <Textarea aria-label="Memory text" value={draft.text} onChange={event => change('text', event.target.value)} maxLength={500} className="mt-4 min-h-40" /> : record.text === record.title ? null : <p className="mt-4 whitespace-pre-wrap break-words text-sm leading-relaxed select-text">{record.text}</p>}
    {baseText !== record.text && changed ? <p className="mt-2 text-xs text-muted-foreground">This source changed while you were editing.<Button variant="ghost" size="sm" className="h-7 px-1 text-xs" onClick={() => { setDraft({ title: record.title, kind: record.kind, groupId: record.groupId || '', tags: record.tags.join(', '), text: record.text }); setBaseText(record.text); setTouched({}); setError(''); }}>Reload current memory</Button></p> : null}
    <div className="mt-4 flex items-center gap-2">
      {record.editable ? <Button variant="ghost" size="sm" className="h-7 px-0 text-xs" onClick={() => setEditText(value => !value)}>{editText ? 'Preview' : 'Edit text'}</Button> : <span className="text-xs text-muted-foreground">Collected from its source · read only here</span>}
      <Button variant="ghost" size="icon-sm" aria-label={record.pinned ? 'Unpin memory' : 'Pin memory'} className="ml-auto" disabled={pending} onClick={() => act(() => api(`/api/memory/${encodeURIComponent(record.id)}/metadata`, { method: 'PATCH', body: JSON.stringify({ pinned: !record.pinned }) }))}><Pin className={cn('size-3.5', record.pinned && 'fill-current')} /></Button>
    </div>
    <MemoryReaders record={record} data={data} act={act} pending={pending} post={post} navigate={navigate} renderAvatar={renderAvatar} />
    <section className="mt-6 border-t pt-5" aria-label="Memory source">
      <h3 className="text-xs font-medium">Source</h3><p className="mt-2 text-sm">{record.sourceLabel}</p><p className="mt-1 text-xs text-muted-foreground">{record.authorName ? `Saved by ${memoryAuthor(record)} · ` : ''}{when(record.updatedAt || record.createdAt)}</p>
      {record.workspace ? <p className="mt-2 break-all text-xs text-muted-foreground select-text">Project: {record.workspace}</p> : null}
      {record.sourcePath ? <p className="mt-2 break-all font-mono text-[11px] leading-relaxed text-muted-foreground select-text">{record.sourcePath}{record.sourceLine ? `:${record.sourceLine}` : ''}</p> : null}
      {record.sourceHref ? <Button variant="ghost" size="sm" className="mt-2 h-7 gap-1 px-0 text-xs" onClick={() => navigate(record.sourceHref)}>{record.sourceType === 'artifact' ? 'Open artifact' : 'Open member memory'}<ArrowUpRight className="size-3" /></Button> : null}
    </section>
    <section className="mt-6 grid gap-3 border-t pt-5" aria-label="Organize memory">
      <h3 className="text-xs font-medium">Organize</h3>
      <label className="grid gap-1.5 text-xs text-muted-foreground">Title<Input aria-label="Memory title" className="h-8 text-sm text-foreground" maxLength={80} value={draft.title} onChange={event => change('title', event.target.value)} /></label>
      <div className="grid grid-cols-2 gap-3"><label className="grid gap-1.5 text-xs text-muted-foreground">Kind<MemoryChoice label="Memory kind" value={draft.kind} onChange={kind => change('kind', kind)} className="w-full min-w-0 border-input">{MEMORY_KINDS.map(kind => <SelectItem key={kind} value={kind} className="capitalize">{kind}</SelectItem>)}</MemoryChoice></label>
      <label className="grid gap-1.5 text-xs text-muted-foreground">Group<MemoryChoice label="Memory group" value={draft.groupId} onChange={groupId => change('groupId', groupId)} className="w-full min-w-0 border-input"><SelectItem value="__all">Ungrouped</SelectItem>{data.groups.map(group => <SelectItem key={group.id} value={group.id}>{group.name}</SelectItem>)}</MemoryChoice></label></div>
      <label className="grid gap-1.5 text-xs text-muted-foreground">Tags, separated by commas<Input aria-label="Memory tags" className="h-8 text-sm text-foreground" value={draft.tags} onChange={event => change('tags', event.target.value)} /></label>
      <div className="flex items-center gap-3"><Button size="sm" variant="outline" disabled={!changed || pending} onClick={save}>Save changes</Button><SaveStatus state={pending ? 'saving' : saved ? 'saved' : 'idle'} /></div>
    </section>
    <section className="mt-6 border-t pt-5" aria-label="Memory relationships">
      <h3 className="text-xs font-medium">Connections <span className="font-normal text-muted-foreground">{links.length}</span></h3>
      {links.map(link => { const otherId = link.from === record.id ? link.to : link.from, other = data.records.find(item => item.id === otherId); return <div key={link.id} className="border-b py-3 text-xs"><button className="text-left hover:underline" onClick={() => onSelect(otherId)}>{other?.title || 'Memory'}</button><p className="mt-1 text-muted-foreground">{link.derived ? 'Computed text similarity' : link.relation}{link.evidence ? ` · ${link.evidence}` : ''}</p>{!link.derived ? <Button variant="ghost" size="sm" className="mt-1 h-6 px-0 text-[11px] text-muted-foreground" disabled={pending} onClick={() => act(() => api(`/api/memory/links/${encodeURIComponent(link.id)}`, { method: 'DELETE' }))}>Remove link</Button> : null}</div>; })}
      {!links.length ? <p className="mt-2 text-xs text-muted-foreground">No saved connections yet.</p> : null}
      <details className="mt-3"><summary className="cursor-pointer text-xs">Connect another memory</summary><div className="mt-3 grid gap-3">
        <MemoryChoice label="Connect to memory" value={target} onChange={setTarget} className="w-full border-input"><SelectItem value="__all">Choose a memory</SelectItem>{data.records.filter(item => item.id !== record.id).map(item => <SelectItem key={item.id} value={item.id}>{item.title}</SelectItem>)}</MemoryChoice>
        <MemoryChoice label="Relationship" value={relation} onChange={setRelation} className="w-full border-input">{['references', 'supports', 'contradicts'].map(kind => <SelectItem key={kind} value={kind}>{kind}</SelectItem>)}</MemoryChoice>
        <Textarea aria-label="Relationship evidence" placeholder="Why are these connected?" value={evidence} maxLength={500} onChange={event => setEvidence(event.target.value)} className="min-h-20 text-xs" />
        <Button size="sm" variant="outline" disabled={!target || !evidence.trim() || pending} onClick={async () => { if (await act(() => api('/api/memory/links', { method: 'POST', body: JSON.stringify({ from: record.id, to: target, relation, evidence }) }))) { setTarget(''); setEvidence(''); } }}>Save connection</Button>
      </div></details>
    </section>
    {copies.length ? <section className="mt-6 border-t pt-5" aria-label="Copies"><h3 className="text-xs font-medium">Also kept by</h3><p className="mt-2 text-sm">{copies.map(copy => data.members.find(member => member.id === copy.ownerId)?.name || 'the team').join(', ')}</p>{[record, ...copies].every(item => item.sourceType === 'team' && item.scope !== 'project') ? <Button variant="ghost" size="sm" className="mt-1 h-7 px-0 text-xs" disabled={pending} onClick={() => act(async () => { const kept = await post('/api/memory/combine', { ids: [record.id, ...copies.map(copy => copy.id)] }); if (kept.id !== record.id) onSelect(kept.id); })}>Combine into one they all read</Button> : <p className="mt-1 text-xs text-muted-foreground">These are in the members’ own profiles, so each keeps its copy.</p>}</section> : null}
    {record.editable ? <div className="mt-6 border-t pt-3" onMouseLeave={() => setForgetting(false)}><Button variant="ghost" size="sm" className="px-0 text-xs text-destructive" disabled={pending} onClick={async () => { if (!forgetting) return setForgetting(true); if (await act(() => api(`/api/memory/${encodeURIComponent(record.id)}`, { method: 'DELETE' }))) { onForgotten([record.id]); onClose(); } }}>{forgetting ? 'Confirm forget memory' : 'Forget memory'}</Button></div> : null}
    {error ? <p role="alert" className="mt-4 text-xs text-destructive">{error}</p> : null}
  </aside>;
}
