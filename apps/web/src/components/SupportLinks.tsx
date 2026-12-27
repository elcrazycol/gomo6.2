import { Bug, LifeBuoy } from "lucide-react";

import { PrefetchLink } from "@/components/PrefetchLink";
import { cn } from "@/lib/utils";

/**
 * Compact pair of support entry points that replaced the old Mr. Random slot
 * in the sidebar and mobile menu. Short visible labels keep both buttons on
 * one line; aria-label/title carry the full action names.
 */
export const SupportLinks = ({ className }: { className?: string }) => (
  <div className={cn("grid grid-cols-2 gap-1.5", className)}>
    <PrefetchLink
      to="/tickets/bugs"
      aria-label="Сообщить о баге"
      title="Сообщить о баге"
      className="flex min-h-9 items-center justify-center gap-1.5 rounded-[var(--card-radius)] border border-border/70 bg-surface px-2 py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
    >
      <Bug className="h-3.5 w-3.5 shrink-0 text-primary/80" />
      <span className="truncate">Баг</span>
    </PrefetchLink>
    <PrefetchLink
      to="/tickets/admin"
      aria-label="Связаться с администрацией"
      title="Связаться с администрацией"
      className="flex min-h-9 items-center justify-center gap-1.5 rounded-[var(--card-radius)] border border-border/70 bg-surface px-2 py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
    >
      <LifeBuoy className="h-3.5 w-3.5 shrink-0 text-primary/80" />
      <span className="truncate">Админ</span>
    </PrefetchLink>
  </div>
);

export default SupportLinks;
