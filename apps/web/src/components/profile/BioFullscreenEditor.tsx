import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, Check, Loader2, Paperclip } from "lucide-react";
import { BioEditor, type BioEditorHandle } from "@/components/profile/BioEditor";
import type { MediaAttachment } from "@/components/editor/media/mediaSchema";
import { cn } from "@/lib/utils";

export interface BioFullscreenEditorProps {
  contentJson?: unknown;
  legacyContent?: string | null;
  resetKey?: string | number;
  initialAttachments: MediaAttachment[];
  onAttachmentsChange: (attachments: MediaAttachment[]) => void;
  onChange: (value: { json: unknown; text: string }) => void;
  /** Close the overlay and return to the profile edit panel. */
  onClose: () => void;
  /** Finish editing the whole profile (save + exit edit mode). */
  onSaveAndExit?: () => void | Promise<void>;
}

/**
 * Full-viewport rich bio editor. Mounted only while editing so the heavy
 * Tiptap/media code is not alive on the profile page. The enter/exit animation
 * touches only opacity + transform (no blur/backdrop-filter/large shadows) and
 * is disabled for prefers-reduced-motion.
 */
export function BioFullscreenEditor({
  contentJson,
  legacyContent,
  resetKey,
  initialAttachments,
  onAttachmentsChange,
  onChange,
  onClose,
  onSaveAndExit,
}: BioFullscreenEditorProps) {
  const editorRef = useRef<BioEditorHandle>(null);
  const [visible, setVisible] = useState(false);
  const [uploading, setUploading] = useState(false);
  const closingRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const reducedMotion = useRef(
    typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  ).current;

  // Next frame so the initial opacity-0/translate state is committed first;
  // then the browser transitions only opacity + transform. The timeout fallback
  // covers backgrounded tabs where rAF is throttled/paused.
  useEffect(() => {
    let raf = 0;
    let timeout = 0;
    const show = () => setVisible(true);
    raf = requestAnimationFrame(show);
    timeout = window.setTimeout(show, 60);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(timeout);
    };
  }, []);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  // Lock background scroll while the fullscreen sheet is up, restore on exit.
  useEffect(() => {
    const prevHtmlOverflow = document.documentElement.style.overflow;
    const prevBodyOverflow = document.body.style.overflow;
    document.documentElement.style.overflow = "hidden";
    document.body.style.overflow = "hidden";
    return () => {
      document.documentElement.style.overflow = prevHtmlOverflow;
      document.body.style.overflow = prevBodyOverflow;
    };
  }, []);

  const finishClose = useCallback(
    (after?: () => void | Promise<void>) => {
      if (closingRef.current) return;
      closingRef.current = true;
      setVisible(false);
      const finish = () => {
        void after?.();
        onClose();
      };
      if (reducedMotion) {
        finish();
        return;
      }
      timerRef.current = window.setTimeout(finish, 190);
    },
    [onClose, reducedMotion],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Let an open inner dialog (link card, spoiler, YouTube) handle Escape.
      if (document.querySelector('[role="dialog"][data-state="open"]')) return;
      event.preventDefault();
      finishClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [finishClose]);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Редактирование био"
      data-testid="bio-fullscreen-editor"
      className={cn(
        "fixed inset-0 z-[100] flex flex-col bg-background text-foreground will-change-transform",
        "transition-[opacity,transform] ease-out",
        reducedMotion ? "duration-0" : "duration-200",
        visible ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-3 opacity-0",
      )}
    >
      <header className="flex shrink-0 items-center gap-1 border-b border-border/60 px-2 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <button
          type="button"
          onClick={() => finishClose()}
          title="Назад"
          aria-label="Назад"
          className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <ArrowLeft className="h-[18px] w-[18px]" />
        </button>
        <h2 className="min-w-0 flex-1 truncate text-center text-sm font-semibold">
          О себе
        </h2>
        <button
          type="button"
          onClick={() => editorRef.current?.openFilePicker()}
          disabled={uploading}
          title="Добавить изображение"
          aria-label="Добавить изображение"
          className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Paperclip className="h-4 w-4" />}
        </button>
        <button
          type="button"
          onClick={() => editorRef.current?.insertSlash()}
          title="Команды (/)"
          aria-label="Открыть меню команд"
          className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <span aria-hidden="true" className="text-[19px] font-bold leading-none">/</span>
        </button>
        <button
          type="button"
          onClick={() => finishClose(onSaveAndExit)}
          disabled={uploading}
          title="Сохранить"
          aria-label="Сохранить"
          className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-primary px-3 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <Check className="h-4 w-4" />
          <span className="hidden sm:inline">Сохранить</span>
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3">
        <div className="mx-auto w-full max-w-2xl">
          <BioEditor
            ref={editorRef}
            contentJson={contentJson}
            legacyContent={legacyContent}
            resetKey={resetKey}
            initialAttachments={initialAttachments}
            onAttachmentsChange={onAttachmentsChange}
            onChange={onChange}
            onUploadingChange={setUploading}
          />
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default BioFullscreenEditor;
