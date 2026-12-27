import { useState } from "react";
import { Flag, MoreVertical } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ReportDialog } from "@/components/moderation/ReportDialog";
import { useIsReported } from "@/components/moderation/reportState";
import { cn } from "@/lib/utils";

export type ProfileReportField = "username" | "avatar" | "bio" | "flair";

const TARGET_TYPES: Record<ProfileReportField, string> = {
  username: "profile_username",
  avatar: "profile_avatar",
  bio: "profile_bio",
  flair: "profile_flair",
};

interface ProfileFieldReportMenuProps {
  field: ProfileReportField;
  /** Profile owner's user id — the per-field target id. */
  userId: string;
  /** Russian field label for the accessible name and menu item. */
  fieldLabel: string;
  className?: string;
  /** "lightbox" matches the media viewer's bare circular top-bar controls. */
  variant?: "inline" | "lightbox";
}

/**
 * Compact «⋯» menu next to one profile element (username, avatar, bio, flair).
 * Only rendered for foreign profiles of signed-in viewers; reports go through
 * the same moderation queue as wall posts and threads, with one report per
 * user per profile field.
 */
export function ProfileFieldReportMenu({
  field,
  userId,
  fieldLabel,
  className,
  variant = "inline",
}: ProfileFieldReportMenuProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const targetType = TARGET_TYPES[field];
  const alreadyReported = useIsReported(targetType, userId);
  const label = `Пожаловаться на ${fieldLabel}`;

  return (
    <>
      <DropdownMenu modal={false} open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={label}
            title={label}
            className={cn(
              variant === "lightbox"
                ? "msg-lightbox-action h-[38px] w-[38px] shrink-0 rounded-full p-0 text-white hover:bg-white/24 hover:text-white focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:ring-offset-0"
                : "h-7 w-7 shrink-0 rounded-full bg-transparent p-0 text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
              className,
            )}
          >
            <MoreVertical
              className={variant === "lightbox" ? "h-[18px] w-[18px]" : "h-3.5 w-3.5"}
              style={variant === "lightbox" ? { width: 18, height: 18 } : undefined}
            />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            disabled={alreadyReported}
            onClick={() => {
              setMenuOpen(false);
              if (!alreadyReported) setReportOpen(true);
            }}
            title={alreadyReported ? "Вы уже пожаловались" : label}
            className={
              alreadyReported
                ? "text-muted-foreground"
                : "text-orange-600 focus:bg-orange-500/15 focus:text-orange-600"
            }
          >
            <Flag className="mr-2 h-4 w-4" />
            {alreadyReported ? "Вы уже пожаловались" : label}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <ReportDialog
        open={reportOpen}
        onOpenChange={setReportOpen}
        targetType={targetType}
        targetId={userId}
        targetLabel={`на ${fieldLabel}`}
      />
    </>
  );
}
