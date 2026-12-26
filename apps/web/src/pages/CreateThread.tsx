// Global topic composer. A topic is a single global feed entry; topic tags
// live in their own quiet field under the editor (suggested from the trusted
// dictionary) and are published separately — they never appear in the post
// body and are only visible through the post menu.

import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "@/integrations/api/compat";
import { invalidateByPrefix } from "@/integrations/api/queryCache";
import { toast } from "sonner";
import type { AttachmentMeta } from "@/utils/mediaUpload";
import { RichComposer, type RichComposerPayload } from "@/components/composer/RichComposer";
import { TopicTagsField } from "@/components/composer/TopicTagsField";
import { entityParam } from "@/utils/entityUrl";
import type { SelectedTag } from "@/utils/tags";

const DRAFT_PREFIX = "gomo6:topic-draft:";

interface TopicDraft {
  contentJson: unknown;
  attachments: AttachmentMeta[];
  tags?: SelectedTag[];
}

const CreateThread = () => {
  const navigate = useNavigate();
  const [contentJson, setContentJson] = useState<unknown>(null);
  const [selectedTags, setSelectedTags] = useState<SelectedTag[]>([]);
  const [restored, setRestored] = useState<TopicDraft | null>(null);

  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftKey = DRAFT_PREFIX + "new";

  // Restore the autosaved draft (body + tags).
  useEffect(() => {
    try {
      const raw = localStorage.getItem(draftKey);
      if (!raw) return;
      const draft = JSON.parse(raw) as TopicDraft & { title?: string };
      if (draft?.contentJson || (draft?.tags && draft.tags.length > 0)) {
        setContentJson(draft.contentJson ?? null);
        if (Array.isArray(draft.tags)) setSelectedTags(draft.tags);
        setRestored({
          contentJson: draft.contentJson ?? null,
          attachments: [],
          tags: Array.isArray(draft.tags) ? draft.tags : [],
        });
      }
    } catch {
      // Corrupt draft — ignore.
    }
  }, [draftKey]);

  // Autosave (debounced).
  useEffect(() => {
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    draftTimerRef.current = setTimeout(() => {
      try {
        localStorage.setItem(
          draftKey,
          JSON.stringify({ contentJson, attachments: [], tags: selectedTags } satisfies TopicDraft),
        );
      } catch {
        // Storage full — publishing still works.
      }
    }, 350);
    return () => {
      if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    };
  }, [contentJson, selectedTags, draftKey]);

  // Closing returns to whatever is underneath: the background page in overlay
  // mode, or the previous entry for a direct visit. A bookmarked /create has
  // no history to go back to — fall back to the feed instead of a dead X.
  const handleClose = useCallback(() => {
    if (typeof window !== "undefined" && window.history.length > 1) {
      navigate(-1);
    } else {
      navigate("/feed", { replace: true });
    }
  }, [navigate]);

  const handlePublish = useCallback(
    async ({ json, text, attachments }: RichComposerPayload) => {
      // A post is its body: text or media (a bare photo needs no caption).
      if (!text.trim() && attachments.length === 0) {
        toast.error("Добавьте текст или медиафайл");
        return;
      }

      const imageAttachments = attachments.filter((att) => att.type === "image");
      const payload: Record<string, unknown> = {
        content: text.trim(),
        content_json: json,
        image_urls: imageAttachments.map((a) => a.url),
        attachments: attachments.length ? attachments : null,
        tags: selectedTags.map((tag) => tag.name),
      };

      const session = await api.auth.getSession();
      const token = session.data.session?.access_token;
      if (!token) {
        toast.error("Нужно войти в аккаунт");
        navigate("/auth");
        return;
      }

      try {
        const response = await fetch("/api/rpc/create_thread", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify(payload),
        });

        if (!response.ok) {
          const errData = await response.json().catch(() => ({}));
          toast.error(errData.error || "Ошибка при создании темы");
          return;
        }

        const responseData = await response.json();
        const threadData = responseData.data || responseData;
        if (!threadData?.id) {
          toast.error("Не удалось получить ID темы");
          return;
        }

        toast.success("Тема создана");
        try {
          localStorage.removeItem(draftKey);
        } catch {
          // ignore
        }
        invalidateByPrefix("/api/v1/threads");
        invalidateByPrefix("/api/v1/feed");
        navigate(`/thread/${entityParam(threadData)}`, { replace: true });
      } catch (err) {
        console.error("CreateThread error:", err);
        toast.error("Ошибка при создании темы");
      }
    },
    [navigate, draftKey, selectedTags],
  );

  return (
    <RichComposer
      bucket="content"
      testId="topic-composer"
      headerLabel={<span className="text-sm font-semibold">Новая тема</span>}
      placeholder="Текст записи…"
      escapeDisabled={false}
      initialContentJson={restored?.contentJson ?? contentJson}
      autoFocusEditor
      onChange={({ json }) => setContentJson(json)}
      belowEditor={
        <TopicTagsField value={selectedTags} onChange={setSelectedTags} />
      }
      onPublish={handlePublish}
      onClose={handleClose}
    />
  );
};

export default CreateThread;
