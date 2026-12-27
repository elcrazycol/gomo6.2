import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ImagePlus, Loader2, Send, X } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { uploadTicketAttachment, type TicketAttachment } from "@/services/ticketsApi";
import { cn } from "@/lib/utils";

const MAX_FILES = 10;
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_TEXT = 8000;

interface PendingFile {
  file: File;
  previewUrl: string;
}

interface TicketComposerProps {
  userId: string;
  onSubmit: (body: string, attachments: TicketAttachment[]) => Promise<void>;
  placeholder?: string;
  submitLabel?: string;
  autoFocus?: boolean;
  className?: string;
}

const isAllowedFile = (file: File): boolean => {
  if (file.type.startsWith("image/") || file.type.startsWith("video/")) return true;
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  return ["jpg", "jpeg", "png", "gif", "webp", "mp4", "webm", "mov", "m4v"].includes(ext);
};

/**
 * Minimal ticket message composer: text + photos/videos (one private upload
 * namespace) + send. Used both for opening a ticket and replying in a thread.
 */
export const TicketComposer = ({
  userId,
  onSubmit,
  placeholder = "Опишите проблему…",
  submitLabel = "Отправить",
  autoFocus = false,
  className,
}: TicketComposerProps) => {
  const [body, setBody] = useState("");
  const [pending, setPending] = useState<PendingFile[]>([]);
  const pendingRef = useRef<PendingFile[]>([]);
  pendingRef.current = pending;
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [uploadLabel, setUploadLabel] = useState("");

  useEffect(
    () => () => {
      for (const item of pendingRef.current) URL.revokeObjectURL(item.previewUrl);
    },
    [],
  );

  const removePending = (index: number) => {
    setPending((prev) => {
      const item = prev[index];
      if (item) URL.revokeObjectURL(item.previewUrl);
      return prev.filter((_, i) => i !== index);
    });
  };

  const handleFiles = (list: FileList | null) => {
    if (!list || list.length === 0) return;
    const next: PendingFile[] = [];
    for (const file of Array.from(list)) {
      if (!isAllowedFile(file)) {
        toast.error("Можно прикреплять только фото и видео");
        continue;
      }
      if (file.size > MAX_FILE_BYTES) {
        toast.error(`Файл «${file.name}» больше 50 МБ`);
        continue;
      }
      if (pending.length + next.length >= MAX_FILES) {
        toast.error(`Максимум ${MAX_FILES} вложений`);
        break;
      }
      next.push({ file, previewUrl: URL.createObjectURL(file) });
    }
    if (next.length) setPending((prev) => [...prev, ...next]);
    if (inputRef.current) inputRef.current.value = "";
  };

  const submit = async () => {
    if (busy) return;
    const text = body.trim();
    if (!text && pending.length === 0) return;
    if (text.length > MAX_TEXT) {
      toast.error("Сообщение слишком длинное");
      return;
    }
    setBusy(true);
    try {
      const attachments: TicketAttachment[] = [];
      for (let i = 0; i < pending.length; i++) {
        const item = pending[i];
        setUploadLabel(
          `Загрузка ${i + 1}/${pending.length}…`,
        );
        attachments.push(
          await uploadTicketAttachment(item.file, userId, (percent) => {
            setUploadLabel(`Загрузка ${i + 1}/${pending.length} · ${percent}%`);
          }),
        );
      }
      await onSubmit(text, attachments);
      setBody("");
      setPending((prev) => {
        for (const item of prev) URL.revokeObjectURL(item.previewUrl);
        return [];
      });
    } catch (err) {
      const e = err as { message?: string };
      toast.error(e.message || "Не удалось отправить сообщение");
    } finally {
      setBusy(false);
      setUploadLabel("");
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void submit();
    }
  };

  return (
    <div className={cn("space-y-2", className)}>
      {pending.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {pending.map((item, index) => (
            <div
              key={`${item.file.name}-${index}`}
              className="relative h-20 w-20 overflow-hidden rounded-lg border border-border/70 bg-muted/40"
            >
              {item.file.type.startsWith("video/") ? (
                <video
                  src={item.previewUrl}
                  muted
                  playsInline
                  preload="metadata"
                  className="h-full w-full object-cover"
                />
              ) : (
                <img
                  src={item.previewUrl}
                  alt={item.file.name}
                  className="h-full w-full object-cover"
                />
              )}
              <button
                type="button"
                aria-label={`Убрать ${item.file.name}`}
                onClick={() => removePending(index)}
                disabled={busy}
                className="absolute right-1 top-1 grid h-5 w-5 place-items-center rounded-full bg-black/70 text-white transition-colors hover:bg-black"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="rounded-xl border border-border/70 bg-background focus-within:border-primary/50 focus-within:ring-1 focus-within:ring-primary/25">
        <textarea
          value={body}
          onChange={(event) => setBody(event.target.value.slice(0, MAX_TEXT))}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          rows={3}
          autoFocus={autoFocus}
          disabled={busy}
          className="w-full resize-none bg-transparent px-3 pb-1 pt-2.5 text-sm outline-none placeholder:text-muted-foreground/60"
        />
        <div className="flex items-center gap-1.5 px-2 pb-2">
          <input
            ref={inputRef}
            type="file"
            accept="image/*,video/*"
            multiple
            className="hidden"
            onChange={(event) => handleFiles(event.target.files)}
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => inputRef.current?.click()}
            disabled={busy || pending.length >= MAX_FILES}
          >
            <ImagePlus className="h-4 w-4" />
            Фото/видео
          </Button>
          {uploadLabel && (
            <span className="truncate text-[11px] text-muted-foreground">{uploadLabel}</span>
          )}
          <Button
            type="button"
            size="sm"
            className="ml-auto h-8 gap-1.5 rounded-full px-3 text-xs"
            onClick={() => void submit()}
            disabled={busy || (!body.trim() && pending.length === 0)}
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
            {submitLabel}
          </Button>
        </div>
      </div>
      <p className="px-1 text-[11px] text-muted-foreground/70">
        Ctrl/⌘ + Enter — отправить
      </p>
    </div>
  );
};
