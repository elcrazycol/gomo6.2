// Full topic editor for an existing thread. It reuses the exact RichComposer
// machine the create page uses (inline media, spoilers, link cards, YouTube,
// emoji, hashtag autocomplete, drag & drop, image editor) and adds the same
// editable title field, so editing never falls back to a stripped-down text box.

import { useCallback, useMemo, useState } from "react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { RichComposer, type RichComposerPayload } from "@/components/composer/RichComposer";
import {
  appendAttachmentsAsMedia,
  countMediaNodes,
  ensureAttachmentIds,
  type MediaAttachment,
} from "@/components/editor/media/mediaSchema";
import { EMPTY_EDITOR_STATE, normalizeContent } from "@/utils/contentConverter";
import { extractHashtags } from "@/utils/tags";

export interface EditThreadPayload extends RichComposerPayload {
  title: string;
  tags: string[];
}

interface EditThreadComposerProps {
  initialTitle: string;
  initialContentJson?: unknown;
  initialLegacyContent?: string;
  initialAttachments?: MediaAttachment[];
  /** Performs the update; resolve true when the parent closes the editor. */
  onSubmit: (payload: EditThreadPayload) => Promise<boolean>;
  onClose: () => void;
}

export const EditThreadComposer = ({
  initialTitle,
  initialContentJson,
  initialLegacyContent,
  initialAttachments = [],
  onSubmit,
  onClose,
}: EditThreadComposerProps) => {
  const [title, setTitle] = useState(initialTitle);
  const mediaAttachments = useMemo(
    () => ensureAttachmentIds(initialAttachments),
    [initialAttachments],
  );
  const initialDocument = useMemo(() => {
    const base = normalizeContent(initialContentJson, initialLegacyContent) ?? EMPTY_EDITOR_STATE;
    return appendAttachmentsAsMedia(base, mediaAttachments);
  }, [initialContentJson, initialLegacyContent, mediaAttachments]);
  const [hasMedia, setHasMedia] = useState(() => countMediaNodes(initialDocument) > 0);

  const handlePublish = useCallback(
    async (payload: RichComposerPayload) => {
      if (!title.trim() && payload.attachments.length === 0) {
        toast.error("Введите заголовок или прикрепите фото");
        return;
      }
      if (!payload.text.trim() && payload.attachments.length === 0) {
        toast.error("Добавьте текст или медиафайл");
        return;
      }
      const ok = await onSubmit({
        ...payload,
        title: title.trim(),
        tags: extractHashtags(payload.text),
      });
      if (ok) onClose();
    },
    [onClose, onSubmit, title],
  );

  return (
    <RichComposer
      bucket="content"
      testId="thread-edit-composer"
      headerLabel={<span className="text-sm font-semibold">Редактирование записи</span>}
      placeholder="Текст записи…"
      publishLabel="Сохранить"
      escapeDisabled={false}
      enableTagSuggestions
      initialContentJson={initialDocument}
      initialAttachments={mediaAttachments}
      publishDisabled={!title.trim() && !hasMedia}
      onChange={({ json }) => setHasMedia(countMediaNodes(json) > 0)}
      onPublish={handlePublish}
      onClose={onClose}
    >
      <div className="shrink-0 px-4 pt-2.5">
        <div>
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={200}
            placeholder="Заголовок темы"
            autoFocus
            className="border-0 bg-transparent px-0 text-lg font-semibold shadow-none focus-visible:border-0 focus-visible:ring-0 focus-visible:ring-offset-0 sm:text-xl"
          />
          {title.length > 0 && (
            <div className={`-mt-0.5 pr-1 text-right text-[11px] ${title.length > 190 ? "text-destructive" : "text-muted-foreground"}`}>
              {title.length}/200
            </div>
          )}
        </div>
      </div>
    </RichComposer>
  );
};
