import { ChevronDown, CircleAlert, Info } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

// Keep the next action in the reading flow. Only the icon signals severity.
export function SettingsNotice({ title, children, detail, detailLabel = "Details", tone = "error", role = "alert", className, ...props }) {
  const Icon = tone === "info" ? Info : CircleAlert;
  return (
    <Alert {...props} role={role} className={cn("settings-notice min-w-0 rounded-none border-0 bg-transparent px-0 py-1 text-foreground", className)}>
      <Icon aria-hidden="true" data-tone={tone} />
      {title && <AlertTitle className="line-clamp-none text-sm">{title}</AlertTitle>}
      <AlertDescription className="min-w-0 text-[13px] leading-5 [overflow-wrap:anywhere]">
        <div>{children}</div>
        {detail && (
          <Collapsible className="min-w-0 max-w-full">
            <CollapsibleTrigger asChild>
              <Button type="button" variant="link" size="sm" className="group h-auto gap-1 p-0 text-xs font-medium text-foreground">
                {detailLabel}<ChevronDown aria-hidden="true" className="size-3 group-data-[state=open]:rotate-180" />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-1 text-xs leading-5">{detail}</CollapsibleContent>
          </Collapsible>
        )}
      </AlertDescription>
    </Alert>
  );
}
