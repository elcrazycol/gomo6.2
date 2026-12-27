import { useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

import type { TicketAttachment } from "@/services/ticketsApi";
import { storageUrl } from "@/utils/storage";
import { cn } from "@/lib/utils";

const attachmentSrc = (key?: string | null): string | undefined =>
  key ? storageUrl("uploads", key) || undefined : undefined;

/** Photo/video attachment grid used by ticket messages. */
export const TicketAttachments = ({
  attachments,
  className,
}: {
  attachments: TicketAttachment[];
  className?: string;
}) => {
  const [preview, setPreview] = useState<TicketAttachment | null>(null);
  if (!attachments?.length) return null;

  const previewSrc = preview ? attachmentSrc(preview.url) : null;
  const previewPoster = preview ? attachmentSrc(preview.poster_key) : undefined;

  return (
    <>
      <div className={cn("mt-2 grid grid-cols-2 gap-1.5 sm:max-w-md", className)}>
        {attachments.map((a, index) => {
          const src = attachmentSrc(a.url);
          if (!src) return null;
          if (a.type === "video") {
            return (
              <video
                key={`${a.url}-${index}`}
                src={src}
                poster={attachmentSrc(a.poster_key)}
                controls
                playsInline
                preload="metadata"
                className="max-h-64 w-full rounded-lg border border-border/60 bg-black object-contain"
              />
            );
          }
          return (
            <button
              key={`${a.url}-${index}`}
              type="button"
              onClick={() => setPreview(a)}
              className="overflow-hidden rounded-lg border border-border/60 bg-muted/30 transition-opacity hover:opacity-90"
              aria-label={a.name ? `Открыть ${a.name}` : "Открыть изображение"}
            >
              <img
                src={src}
                alt={a.name || "Вложение"}
                decoding="async"
                className="max-h-56 w-full object-cover"
              />
            </button>
          );
        })}
      </div>

      {preview &&
        previewSrc &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Просмотр вложения"
            className="fixed inset-0 z-[120] flex items-center justify-center bg-black/85 p-4"
            onClick={() => setPreview(null)}
          >
            <button
              type="button"
              aria-label="Закрыть"
              onClick={() => setPreview(null)}
              className="absolute right-4 top-4 grid h-10 w-10 place-items-center rounded-full bg-black/60 text-white transition-colors hover:bg-black/80"
            >
              <X className="h-5 w-5" />
            </button>
            {preview.type === "video" ? (
              <video
                src={previewSrc}
                poster={previewPoster}
                controls
                autoPlay
                playsInline
                className="max-h-full max-w-full rounded-lg"
                onClick={(event) => event.stopPropagation()}
              />
            ) : (
              <img
                src={previewSrc}
                alt={preview.name || "Вложение"}
                className="max-h-full max-w-full rounded-lg object-contain"
                onClick={(event) => event.stopPropagation()}
              />
            )}
          </div>,
          document.body,
        )}
    </>
  );
};
