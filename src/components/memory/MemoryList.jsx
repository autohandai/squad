import { useMemo } from "react";
import { Pin } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { channelLabel, channelOf, foldCopies, matchParts, memoryDay, scopeLabel } from "@/lib/memory-graph";
import { cn } from "@/lib/utils";

const day = value => value && Number.isFinite(Date.parse(value)) ? new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }).format(new Date(value)) : '';
const Marked = ({ text, query }) => matchParts(text, query).map(([part, match], index) => match ? <mark key={index} className="rounded-[2px] bg-amber-300/40 text-inherit dark:bg-amber-400/25">{part}</mark> : part);

/** The same memories as the graph, one row a fact, with its copies folded in (ADR-0368). */
export function MemoryList({ records, members, channels, colors, query, sort, selectedId, onSelect, chosen, onChoose, renderAvatar }) {
  const rows = useMemo(() => foldCopies(records), [records]);
  const byId = useMemo(() => new Map(members.map(member => [member.id, member])), [members]);
  const dated = !query && (sort === 'recent' || sort === 'oldest');
  // Arrow keys walk the rows; Enter opens one, as a click does.
  function walk(event) {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step || !event.target.closest('[data-memory-row]')) return;
    const all = [...event.currentTarget.querySelectorAll('[data-memory-row]')], next = all[all.indexOf(event.target.closest('[data-memory-row]')) + step];
    if (next) { event.preventDefault(); next.focus(); }
  }
  let heading = '';
  return <div className="min-h-0 flex-1 overflow-y-auto px-5 sm:px-8" role="tabpanel" aria-label="Memory list" onKeyDown={walk}>
    {rows.map(({ record, copies }) => {
      const label = dated ? memoryDay(record) : '', isNew = label !== heading; heading = label;
      const owner = byId.get(record.ownerId), all = [record, ...copies], ids = all.map(item => item.id), picked = ids.every(id => chosen.has(id));
      const room = channels.find(channel => channel.id === channelOf(record));
      return <div key={record.id}>
        {label && isNew ? <h2 className="pb-1 pt-6 text-xs font-medium text-muted-foreground">{label}</h2> : null}
        <div className={cn('group/row flex items-start gap-3 border-b py-3.5', ids.includes(selectedId) && 'bg-muted/50')}>
          <Checkbox aria-label={`Choose: ${record.title}`} checked={picked} onCheckedChange={checked => onChoose(ids, checked === true)} className={cn('mt-1 shrink-0', !chosen.size && 'opacity-40 group-hover/row:opacity-100 focus-visible:opacity-100')} />
          <button type="button" data-memory-row={record.id} className="flex min-w-0 flex-1 gap-3 text-left" onClick={() => onSelect(record.id)}>
            <span className="shrink-0" aria-hidden="true">{owner && renderAvatar ? renderAvatar(owner, 'size-6') : <span className="mt-2 block size-2 rounded-full" style={{ backgroundColor: colors[record.ownerId] || 'currentColor' }} />}</span>
            <span className="min-w-0 flex-1">
              {record.title !== record.text && !record.text.startsWith(record.title) ? <span className="block text-sm font-medium"><Marked text={record.title} query={query} /></span> : null}
              <span className="line-clamp-2 block text-sm leading-relaxed"><Marked text={record.text} query={query} />{record.pinned ? <Pin className="ml-2 inline size-3 text-muted-foreground" aria-label="Pinned" /> : null}</span>
              <span className="mt-1 block text-xs text-muted-foreground">{[owner?.name || (record.scope === 'team' ? '' : record.authorName), copies.length ? `also kept by ${copies.map(copy => byId.get(copy.ownerId)?.name || 'the team').join(', ')}` : '', scopeLabel(record, channels), room && !record.workReaders?.length ? `from ${channelLabel(room)}` : '', record.kind === 'memory' ? '' : record.kind].filter(Boolean).join(' · ')}</span>
            </span>
            <span className="shrink-0 pt-0.5 text-xs text-muted-foreground">{day(record.updatedAt || record.createdAt)}</span>
          </button>
        </div>
      </div>;
    })}
  </div>;
}
