import { memo } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Gomo6Mark } from "./Gomo6Mark";
import { useProfileSummary } from "@/hooks/useProfileSummary";
import { cn } from "@/lib/utils";

interface AdminBadgeProps {
  userId: string;
  className?: string;
  iconClassName?: string;
}

/**
 * Значок команды сайта — тот же Gomo6Mark, что и в хедере.
 *
 * Reads the same retained profile-summary hook as the level circle: an
 * invalidation keeps the previous row painted while the fresh summary is in
 * flight, and a transient/guest response can never blank the badge.
 */
export const AdminBadge = memo(({ userId, className, iconClassName }: AdminBadgeProps) => {
  const summary = useProfileSummary(userId || undefined);
  if (!userId || !summary?.is_admin) return null;

  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            className={cn("inline-flex shrink-0 items-center justify-center text-primary cursor-default", className)}
            data-testid="admin-badge"
            data-admin-badge="true"
            role="img"
            aria-label="команда сайта"
          >
            <Gomo6Mark className={cn("h-[1em] w-[1em] shrink-0", iconClassName)} strokeWidth={220} />
          </span>
        </TooltipTrigger>
        <TooltipContent className="rounded-full border-primary/30 bg-card/95 px-3 py-1 text-xs font-medium shadow-lg backdrop-blur">
          <p>команда сайта</p>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
});

AdminBadge.displayName = 'AdminBadge';
