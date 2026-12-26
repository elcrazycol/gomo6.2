// Full post editor for an existing thread. It reuses the exact RichComposer
// machine the create page uses (inline media, spoilers, link cards, YouTube,
// emoji, drag & drop, image editor) plus the dedicated topic-tags row, so
// editing never falls back to a stripped-down text box.

import { useCallback, useMemo, useState } from "react";
import { RichComposer, type RichComposerPayload } from "@/components/composer/RichComposer";
import { TopicTagsField } from "@/components/composer/TopicTagsField";
import {
  appendAttachmentsAsMedia,
  ensureAttachmentIds,
  type MediaAttachment,
} from "@/components/editor/media/mediaSchema";
import { EMPTY_EDITOR_STATE, normalizeContent } from "@/utils/contentConverter";
import type { SelectedTag, TopicTag } from "@/utils/tags";

export interface EditThreadPayload extends RichComposerPayload {
  tags: string[];
}

interface EditThreadComposerProps {
  initialContentJson?: unknown;
  initialLegacyContent?: string;
  initialAttachments?: MediaAttachment[];
  initialTags?: TopicTag[];
  /** Performs the update; resolve true when the parent closes the editor. */
  onSubmit: (payload: EditThreadPayload) => Promise<boolean>;
  onClose: () => void;
}

const toSelectedTags = (tags: TopicTag[] | undefined): SelectedTag[] =>
  (tags ?? []).map((tag) => ({
    slug: tag.slug,
    name: tag.name,
    trusted: tag.status === "trusted",
  }));

export const EditThreadComposer = ({
  initialContentJson,
  initialLegacyContent,
  initialAttachments = [],
  initialTags,
  onSubmit,
  onClose,
}: EditThreadComposerProps) => {
  const [selectedTags, setSelectedTags] = useState<SelectedTag[]>(() => toSelectedTags(initialTags));
  const mediaAttachments = useMemo(
    () => ensureAttachmentIds(initialAttachments),
    [initialAttachments],
  );
  const initialDocument = useMemo(() => {
    const base = normalizeContent(initialContentJson, initialLegacyContent) ?? EMPTY_EDITOR_STATE;
    return appendAttachmentsAsMedia(base, mediaAttachments);
  }, [initialContentJson, initialLegacyContent, mediaAttachments]);

  const handlePublish = useCallback(
    async (payload: RichComposerPayload) => {
      if (!payload.text.trim() && payload.attachments.length === 0) {
        return;
      }
      const ok = await onSubmit({
        ...payload,
        tags: selectedTags.map((tag) => tag.name),
      });
      if (ok) onClose();
    },
    [onClose, onSubmit, selectedTags],
  );

  return (
    <RichComposer
      bucket="content"
      testId="thread-edit-composer"
      headerLabel={<span className="text-sm font-semibold">Редактирование записи</span>}
      placeholder="Текст записи…"
      publishLabel="Сохранить"
      escapeDisabled={false}
      initialContentJson={initialDocument}
      initialAttachments={mediaAttachments}
      autoFocusEditor
      belowEditor={
        <TopicTagsField value={selectedTags} onChange={setSelectedTags} testId="edit-topic-tags-field" />
      }
      onPublish={handlePublish}
      onClose={onClose}
    />
  );
};
