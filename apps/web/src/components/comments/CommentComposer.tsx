import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { PublishButton } from "@/components/PublishButton";
import { usePublishButtonStyle } from "@/lib/publishButtonStyle";

interface CommentComposerProps {
  placeholder?: string;
  submitLabel?: string;
  initialText?: string;
  autoFocus?: boolean;
  compact?: boolean;
  /** Extra controls on the left of the action row (e.g. comment sort). */
  leading?: ReactNode;
  onCancel?: () => void;
  /** Return false to keep the typed text (failed submit / rejected). */
  onSubmit: (text: string) => Promise<boolean | void> | boolean | void;
}

/** Plain, dependency-free textarea composer for comments/replies/edits. */
export const CommentComposer = ({
  placeholder = "Написать комментарий…",
  submitLabel = "Отправить",
  initialText = "",
  autoFocus = false,
  compact = false,
  leading,
  onCancel,
  onSubmit,
}: CommentComposerProps) => {
  const [text, setText] = useState(initialText);
  const [busy, setBusy] = useState(false);
  const publishButtonStyle = usePublishButtonStyle();

  const submit = async () => {
    const value = text.trim();
    if (!value || busy) return;
    setBusy(true);
    try {
      const result = await onSubmit(value);
      if (result !== false) setText("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <textarea
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
            event.preventDefault();
            void submit();
          }
        }}
        placeholder={placeholder}
        autoFocus={autoFocus}
        disabled={busy}
        rows={compact ? 2 : 3}
        className="w-full resize-y rounded-lg border border-border/70 bg-background px-3 py-2 text-sm leading-6 text-foreground outline-none placeholder:text-muted-foreground/70 focus:border-primary/50 disabled:opacity-60"
      />
      <div className="flex flex-wrap items-center gap-2">
        {leading && <div className="mr-auto">{leading}</div>}
        {onCancel && (
          <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={busy}>
            Отмена
          </Button>
        )}
        <PublishButton
          style={publishButtonStyle}
          creating={busy}
          disabled={busy || !text.trim()}
          onClick={() => void submit()}
          label={submitLabel}
        />
      </div>
    </div>
  );
};
