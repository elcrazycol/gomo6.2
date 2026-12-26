import { type ReactNode, useState } from "react";
import { BadgeCheck, Ban, EyeOff, Flag, MoreVertical, ShieldCheck, Tags } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ReportDialog } from "@/components/moderation/ReportDialog";
import { PostTagsDialog } from "@/components/PostTagsDialog";
import { useIsReported } from "@/components/moderation/reportState";
import type { PostTagView } from "@/utils/tags";

interface PostActionsMenuProps {
  /**
   * Polymorphic report target ("wall_post" | "thread" | "post" | "wall_comment"
   * | "user" | "gomosub"). When set, the menu gains a "Пожаловаться" item that
   * opens the report dialog (one report per user per target, enforced
   * server-side).
   */
  targetType?: string;
  targetId?: string;
  /** Menu item label (default "Пожаловаться"). */
  reportLabel?: string;
  /** Dialog title suffix, e.g. "на запись". */
  reportTargetLabel?: string;
  /** Extra menu items rendered above the report item (edit/delete/pin…). */
  children?: ReactNode;
  align?: "start" | "end";
  /** Trigger button tooltip. */
  triggerTitle?: string;
  /** Extra classes for the three-dots trigger (e.g. a glass surface on a profile). */
  triggerClassName?: string;
  /** The viewer blocked this user — the item reads «Разблокировать». */
  blockedByMe?: boolean;
  /** Renders a block/unblock item above the report item when provided. */
  onToggleBlock?: () => void;
  /** «Не интересно» — feed feedback item when the viewer can hide posts. */
  onNotInterested?: () => void;
  /** Tags of the post, shown behind the «Показать теги записи» item. */
  tags?: PostTagView[];
  /** Tiny, near-invisible trigger with no hover bubble (feed cards). */
  subtle?: boolean;
}

/**
 * Shared three-dots actions menu. Callers pass their own management items
 * (pin/edit/delete) as children; the report item and its dialog are built in.
 * Renders nothing when there is nothing to show.
 *
 * Non-modal on purpose: a modal Radix dropdown locks page scroll (overflow:
 * hidden on body), which kills sticky headers/composers — a plain menu doesn't
 * need the focus trap or scroll lock.
 */
export const PostActionsMenu = ({
  targetType,
  targetId,
  reportLabel = "Пожаловаться",
  reportTargetLabel,
  children,
  align = "end",
  triggerTitle = "Меню",
  triggerClassName,
  blockedByMe = false,
  onToggleBlock,
  onNotInterested,
  tags,
  subtle = false,
}: PostActionsMenuProps) => {
  const [reportOpen, setReportOpen] = useState(false);
  const [tagsOpen, setTagsOpen] = useState(false);
  const canReport = Boolean(targetType && targetId);
  const alreadyReported = useIsReported(targetType ?? "", targetId ?? "");
  const hasTags = Boolean(tags && tags.length > 0);
  const hasLeading = Boolean(children || onToggleBlock || hasTags);

  if (!canReport && !children && !onToggleBlock && !onNotInterested && !hasTags) return null;

  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className={cn(
              subtle
                ? "h-6 w-6 shrink-0 rounded-md p-0 text-foreground/20 hover:bg-transparent hover:text-foreground/55 active:bg-transparent data-[state=open]:bg-transparent"
                : "h-9 w-9 rounded-full bg-transparent p-0 text-foreground/70 hover:bg-transparent hover:text-foreground active:bg-transparent data-[state=open]:bg-transparent",
              "outline-none focus:outline-none focus-visible:outline-none focus-visible:ring-0 focus-visible:ring-offset-0",
              triggerClassName,
            )}
            title={triggerTitle}
          >
            <MoreVertical className={subtle ? "h-3.5 w-3.5" : "h-4 w-4"} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align={align}>
          {hasTags && (
            <DropdownMenuItem
              onClick={() => setTagsOpen(true)}
              className="cursor-pointer px-3 py-2 hover:bg-primary/15 hover:text-primary focus:bg-primary/15 focus:text-primary"
              title="Показать теги записи"
            >
              <Tags className="mr-3 h-4 w-4" />
              Показать теги записи
            </DropdownMenuItem>
          )}
          {onToggleBlock && (
            <DropdownMenuItem
              onClick={onToggleBlock}
              className={
                blockedByMe
                  ? "text-green-600 focus:bg-green-500/15 focus:text-green-600"
                  : "text-destructive focus:bg-destructive/15 focus:text-destructive"
              }
              title={blockedByMe ? "Разблокировать" : "Заблокировать"}
            >
              {blockedByMe ? <ShieldCheck className="mr-3 h-4 w-4" /> : <Ban className="mr-3 h-4 w-4" />}
              {blockedByMe ? "Разблокировать" : "Заблокировать"}
            </DropdownMenuItem>
          )}
          {children}
          {hasLeading && (onNotInterested || canReport) && <DropdownMenuSeparator />}
          {onNotInterested && (
            <DropdownMenuItem
              onClick={onNotInterested}
              className="text-muted-foreground focus:bg-muted/60 focus:text-foreground"
              title="Не интересно"
            >
              <EyeOff className="mr-3 h-4 w-4" />
              Не интересно
            </DropdownMenuItem>
          )}
          {canReport &&
            (alreadyReported ? (
              <DropdownMenuItem
                disabled
                className="text-muted-foreground"
                title="Вы уже пожаловались"
              >
                <BadgeCheck className="mr-3 h-4 w-4 text-green-600" />
                Вы уже пожаловались
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem
                onClick={() => setReportOpen(true)}
                className="text-orange-600 focus:bg-orange-500/15 focus:text-orange-600"
                title={reportLabel}
              >
                <Flag className="mr-3 h-4 w-4" />
                {reportLabel}
              </DropdownMenuItem>
            ))}
        </DropdownMenuContent>
      </DropdownMenu>

      {canReport && (
        <ReportDialog
          open={reportOpen}
          onOpenChange={setReportOpen}
          targetType={targetType!}
          targetId={targetId!}
          targetLabel={reportTargetLabel}
        />
      )}

      {hasTags && (
        <PostTagsDialog open={tagsOpen} onOpenChange={setTagsOpen} tags={tags!} />
      )}
    </>
  );
};
