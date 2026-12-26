import { useMemo, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { browserTimeZone, timeZoneChoices, timeZoneOffset } from "@/lib/routines";

/** Time zones by city or offset (ADR-0364): "auckland", "+13", "gmt-5". This computer's zone comes first. */
export function TimeZonePicker({ value, onChange }) {
  const [open, setOpen] = useState(false);
  const zones = useMemo(() => {
    if (!open) return [];
    const here = browserTimeZone();
    return [...new Set([here, value, ...timeZoneChoices()].filter(Boolean))].map((zone) => ({ zone, offset: timeZoneOffset(zone), here: zone === here }));
  }, [open, value]);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" role="combobox" aria-expanded={open} aria-label="Time zone" className="h-9 w-full justify-between px-3 text-sm font-normal sm:w-72">
          <span className="truncate">{String(value || "").replaceAll("_", " ")}</span>
          <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">{timeZoneOffset(value)}<ChevronDown className="size-4 opacity-50" /></span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] min-w-72 p-0">
        <Command filter={(_, search, keywords) => (keywords?.[0]?.includes(search.toLowerCase().trim()) ? 1 : 0)}>
          <CommandInput placeholder="City or offset, like +13" />
          <CommandList className="max-h-64">
            <CommandEmpty>No time zone matches.</CommandEmpty>
            {zones.map(({ zone, offset, here }) => (
              <CommandItem key={zone} value={zone} keywords={[`${zone} ${zone.replaceAll("_", " ")} ${offset}`.toLowerCase()]} onSelect={() => { onChange(zone); setOpen(false); }}>
                <span className="min-w-0 flex-1 truncate">{zone.replaceAll("_", " ")}{here ? <span className="text-muted-foreground"> · this computer</span> : null}</span>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{offset}</span>
                {zone === value ? <Check className="size-3.5" /> : null}
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
