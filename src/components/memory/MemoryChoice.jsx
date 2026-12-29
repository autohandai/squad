import { Select, SelectContent, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

export const when = value => value && Number.isFinite(Date.parse(value)) ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(value)) : 'Time not recorded';

export function MemoryChoice({ label, value, onChange, children, className }) {
  return <Select value={value || '__all'} onValueChange={next => onChange(next === '__all' ? '' : next)}><SelectTrigger aria-label={label} className={cn('h-8 w-auto min-w-32 gap-3 border-transparent bg-transparent text-xs shadow-none', className)}><SelectValue placeholder={label} /></SelectTrigger><SelectContent>{children}</SelectContent></Select>;
}
