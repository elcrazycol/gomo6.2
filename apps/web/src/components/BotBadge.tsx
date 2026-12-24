import { memo } from "react";
import { Bot as BotIcon } from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

interface BotBadgeProps {
  className?: string;
  iconClassName?: string;
}

/**
 * Bot mark shown right of the nickname everywhere (same slot family as the
 * admin mark). Presentational: the caller reads `is_bot` from the shared
 * profile summary, so no extra request is made per badge.
 */
export const BotBadge = memo(({ className, iconClassName }: BotBadgeProps) => {
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            className={cn("inline-flex shrink-0 items-center justify-center text-primary cursor-default", className)}
            data-testid="bot-badge"
            data-bot-badge="true"
            role="img"
            aria-label="бот"
          >
            <BotIcon className={cn("h-[1em] w-[1em] shrink-0", iconClassName)} strokeWidth={2.2} />
          </span>
        </TooltipTrigger>
        <TooltipContent className="rounded-full border-primary/30 bg-card/95 px-3 py-1 text-xs font-medium shadow-lg backdrop-blur">
          <p>бот</p>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
});

BotBadge.displayName = "BotBadge";
