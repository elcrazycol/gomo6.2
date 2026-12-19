import { useCallback, useRef, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { EmojiPanel } from "@/components/emoji/EmojiPanel";
import { cn } from "@/lib/utils";

/**
 * Thin shell around the overlay EmojiPanel for custom-only pickers (reaction
 * settings etc.): custom packs + shared recents, no Unicode tab. Every caller
 * inherits the same overlay behaviour and fixes.
 */
export interface PickedCustomEmoji {
  id: string;
  packId: string;
  name: string;
  url: string;
}

interface CustomEmojiPickerProps {
  /** Called with the picked emoji; the panel closes right after. */
  onSelect: (emoji: PickedCustomEmoji) => void;
  /** Trigger contents. Defaults to a plain "+" tile. */
  children?: ReactNode;
  /** Accessible name for the trigger. */
  label: string;
  /** Extra classes on the trigger wrapper. */
  className?: string;
  title?: string;
}

export const CustomEmojiPicker = ({
  onSelect,
  children,
  label,
  className,
  title,
}: CustomEmojiPickerProps) => {
  const triggerRef = useRef<HTMLElement>(null);

  const handleSelect = useCallback(
    (data: { emojiId: string; packId: string; url: string; name: string }) => {
      onSelect({ id: data.emojiId, packId: data.packId, name: data.name, url: data.url });
    },
    [onSelect],
  );

  return (
    <EmojiPanel
      onEmojiSelect={handleSelect}
      triggerRef={triggerRef}
      closeOnSelect
      title="Выбрать эмодзи"
      triggerAriaLabel={label}
      triggerClassName={cn(
        "inline-flex shrink-0 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
        className,
      )}
    >
      {children ?? (
        <span
          title={title ?? label}
          className="grid h-11 w-11 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
        >
          <Plus className="h-5 w-5" strokeWidth={1.8} aria-hidden="true" />
        </span>
      )}
    </EmojiPanel>
  );
};
