import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { DreamRun, describeDreaming } from "@/components/members/MemberDreaming";
import { minutesLabel } from "@/lib/dreaming";

const clock = value => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(value));
const messages = count => `${count} ${count === 1 ? 'message' : 'messages'}`;

/** What a member's dreaming is doing, or in one sentence why it is doing nothing. */
export function dreamState(row, formatTime, now = Date.now()) {
  const last = row.lastAt ? `Last tidied ${formatTime(row.lastAt)}.` : 'It has not tidied its memory yet.';
  if (row.state === 'running') return 'Tidying its memory now…';
  if (row.state === 'off') return row.waiting ? `Dreaming is off. ${messages(row.waiting)} unread.` : 'Dreaming is off.';
  if (row.state === 'failed') return `Could not tidy: ${String(row.error || 'the engine did not answer').replace(/[.\s]+$/, '')}. ${row.nextAt ? `It tries again at ${clock(row.nextAt)}.` : 'It tries again when you message it or change its engine.'}`;
  if (row.state === 'busy') return `Working. It reads ${messages(row.waiting)} from you when it is quiet.`;
  if (row.state === 'next-turn') return `Reads ${messages(row.waiting)} from you after its next turn.`;
  if (row.state === 'waiting') return Date.parse(row.nextAt) <= now + 60_000 ? `About to read ${messages(row.waiting)} from you.` : `Reads ${messages(row.waiting)} from you at ${clock(row.nextAt)}, if it stays quiet.`;
  return `You have typed nothing new to it. ${last}`;
}

/** Every member's dreaming in one place: what waits, what each dream changed, and a way to take it back (ADR-0368). */
export function MemoryDreams({ api, members, settings, formatTime, onSettings, onChanged, renderAvatar }) {
  const [data, setData] = useState(null), [error, setError] = useState(''), [busy, setBusy] = useState(''), [note, setNote] = useState(''), [showQuiet, setShowQuiet] = useState(false);
  const load = useCallback(() => api('/api/memory/dreams').then(value => { setData(value); setError(''); return value; }, failure => setError(failure.message)), [api]);
  const running = data?.members.some(row => row.state === 'running');
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { const timer = setInterval(() => void load(), running ? 2000 : 15_000); return () => clearInterval(timer); }, [load, running]);
  // A dream that just ended has changed the memories on the other tabs.
  useEffect(() => { if (data && !running) onChanged?.(); }, [running]);
  const names = new Map(members.map(member => [member.id, member]));
  const name = id => names.get(id)?.name || 'A former member';
  async function act(key, work) {
    setBusy(key); setNote('');
    try { setNote(await work() || ''); await load(); onChanged?.(); } catch (failure) { setNote(failure.message); } finally { setBusy(''); }
  }
  const tidy = row => act(row.id, async () => { const result = await api(`/api/memory/dreams/${encodeURIComponent(row.id)}/run`, { method: 'POST', body: '{}' }); return result.started ? '' : `${name(row.id)}: ${result.reason}`; });
  const undo = run => act(run.id, async () => {
    const result = await api(`/api/memory/dreams/${encodeURIComponent(run.memberId)}/runs/${encodeURIComponent(run.id)}/undo`, { method: 'POST', body: '{}' });
    return `Undone.${result.kept ? ` ${result.kept} ${result.kept === 1 ? 'line had' : 'lines had'} changed since and ${result.kept === 1 ? 'was' : 'were'} left as ${result.kept === 1 ? 'it is' : 'they are'}.` : ''}`;
  });
  if (!data) return <div className="grid flex-1 content-start gap-3 px-6 py-6 sm:px-8" aria-label="Loading dreams">{error ? <p role="alert" className="text-sm text-destructive">{error}<Button variant="ghost" size="sm" onClick={load}>Retry</Button></p> : [1, 2, 3].map(row => <Skeleton key={row} className="h-9 w-full max-w-2xl" />)}</div>;
  const active = data.members.filter(row => row.waiting || ['running', 'failed'].includes(row.state)), quiet = data.members.filter(row => !active.includes(row));
  const changed = data.runs.filter(run => ['tidied', 'failed'].includes(run.status)), idle = data.runs.length - changed.length;
  const row = item => <li key={item.id} className="flex items-center gap-3 border-b py-3" data-dream-member={item.id}>
    <span className="shrink-0" aria-hidden="true">{names.get(item.id) ? renderAvatar?.(names.get(item.id), 'size-7') : null}</span>
    <span className="min-w-0 flex-1"><span className="block text-sm font-medium">{name(item.id)}</span><span className={item.state === 'failed' ? 'block text-sm text-destructive' : 'block text-sm text-muted-foreground'}>{dreamState(item, formatTime)}</span></span>
    {item.waiting ? <Button variant="outline" size="sm" disabled={Boolean(busy) || ['running', 'busy'].includes(item.state)} onClick={() => tidy(item)}>{item.state === 'running' ? 'Tidying…' : 'Tidy now'}</Button> : null}
  </li>;
  return <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-12 pt-6 sm:px-8" role="tabpanel" aria-label="Dreaming" data-testid="memory-dreams"><div className="max-w-3xl">
    <p className="text-sm leading-relaxed text-muted-foreground">Between chats, each member reads what you typed to it, one to one or in a channel, and keeps the lines worth remembering in your words. By default: {describeDreaming(settings?.dreaming).toLowerCase()}. <Button variant="link" size="sm" className="h-auto p-0 text-sm" onClick={onSettings}>Change</Button></p>
    {note ? <p role="status" className="mt-4 text-sm">{note}</p> : null}
    {error ? <p role="alert" className="mt-4 text-sm text-destructive">{error}</p> : null}
    <h2 className="mt-8 text-sm font-semibold">Waiting to be read</h2>
    {active.length ? <ul className="mt-2 border-t">{active.map(row)}</ul> : <p className="mt-2 text-sm text-muted-foreground">Nothing. Members read a message you type after {minutesLabel(settings?.dreaming?.idleMinutes || 15, 'quiet')}, unless you chose otherwise.</p>}
    {quiet.length ? <><Button variant="ghost" size="sm" className="mt-2 px-0 text-xs text-muted-foreground" aria-expanded={showQuiet} onClick={() => setShowQuiet(value => !value)}>{showQuiet ? 'Hide' : 'Show'} {quiet.length} {quiet.length === 1 ? 'member' : 'members'} with nothing to read</Button>{showQuiet ? <ul className="border-t">{quiet.map(row)}</ul> : null}</> : null}
    <h2 className="mt-8 text-sm font-semibold">What dreams changed</h2>
    {changed.length ? <div className="mt-2 divide-y border-y">{changed.map(run => <div key={`${run.memberId}:${run.id}`} className="flex items-start gap-3"><span className="mt-4 shrink-0" aria-hidden="true">{names.get(run.memberId) ? renderAvatar?.(names.get(run.memberId), 'size-7') : null}</span><div className="min-w-0 flex-1"><DreamRun run={run} name={name(run.memberId)} formatTime={formatTime} onUndo={() => undo(run)} busy={Boolean(busy)} /></div></div>)}</div> : <p className="mt-2 text-sm text-muted-foreground">No dream has changed a memory yet.</p>}
    {idle ? <p className="mt-3 text-xs text-muted-foreground">{idle} more {idle === 1 ? 'dream' : 'dreams'} read what you typed and found nothing to keep.</p> : null}
  </div></div>;
}
