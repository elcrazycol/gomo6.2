// Global topic composer. Sections were retired: a topic is a single global
// feed entry with optional topic tags (trusted dictionary tags coloured, new
// ones grey pending admin review). The composer is a portal sheet over the
// content underneath — the feed stays mounted when opened as an overlay.

import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "@/integrations/api/compat";
import { invalidateByPrefix } from "@/integrations/api/queryCache";
import { toast } from "sonner";
import type { AttachmentMeta } from "@/utils/mediaUpload";
import { RichComposer, type RichComposerPayload } from "@/components/composer/RichComposer";
import { TagInput } from "@/components/tags/TagInput";
import { countMediaNodes } from "@/components/editor/media/mediaSchema";
import { Input } from "@/components/ui/input";
import { entityParam } from "@/utils/entityUrl";
import type { SelectedTag } from "@/utils/tags";

const DRAFT_PREFIX = "gomo6:topic-draft:";

interface TopicDraft {
  title: string;
  contentJson: unknown;
  attachments: AttachmentMeta[];
  tags?: SelectedTag[];
}

const CreateThread = () => {
  const navigate = useNavigate();
  const [title, setTitle] = useState("");
  const [contentJson, setContentJson] = useState<unknown>(null);
  const [tags, setTags] = useState<SelectedTag[]>([]);
  const [hasMedia, setHasMedia] = useState(false);
  const [restored, setRestored] = useState<TopicDraft | null>(null);

  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftKey = DRAFT_PREFIX + "new";

  // Restore the autosaved draft (title + body + tags).
  useEffect(() => {
    try {
      const raw = localStorage.getItem(draftKey);
      if (!raw) return;
      const draft = JSON.parse(raw) as TopicDraft;
      if (draft?.title || draft?.contentJson) {
        setTitle(draft.title || "");
        setContentJson(draft.contentJson ?? null);
        setHasMedia(countMediaNodes(draft.contentJson) > 0);
        if (Array.isArray(draft.tags)) {
          setTags(draft.tags.filter((t) => t && typeof t.slug === "string" && typeof t.name === "string"));
        }
        setRestored({ title: draft.title || "", contentJson: draft.contentJson ?? null, attachments: [] });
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
          JSON.stringify({ title, contentJson, attachments: [], tags } satisfies TopicDraft),
        );
      } catch {
        // Storage full — publishing still works.
      }
    }, 350);
    return () => {
      if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    };
  }, [title, contentJson, tags, draftKey]);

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
      if (!title.trim() && attachments.length === 0) {
        toast.error("Введите заголовок или прикрепите фото");
        return;
      }
      // The body may be media-only — a bare photo post needs neither title nor text.
      if (!text.trim() && attachments.length === 0) {
        toast.error("Добавьте текст или медиафайл");
        return;
      }

      const imageAttachments = attachments.filter((att) => att.type === "image");
      const payload: Record<string, unknown> = {
        title: title.trim(),
        content: text.trim(),
        content_json: json,
        image_urls: imageAttachments.map((a) => a.url),
        attachments: attachments.length ? attachments : null,
        tags: tags.map((t) => t.name),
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
    [navigate, title, tags, draftKey],
  );

  return (
    <RichComposer
      bucket="content"
      testId="topic-composer"
      headerLabel={<span className="text-sm font-semibold">Новая тема</span>}
      placeholder="Текст записи…"
      initialContentJson={restored?.contentJson ?? contentJson}
      publishDisabled={!title.trim() && !hasMedia}
      onChange={({ json }) => {
        setContentJson(json);
        setHasMedia(countMediaNodes(json) > 0);
      }}
      onPublish={handlePublish}
      onClose={handleClose}
    >
      <div className="shrink-0 space-y-2 px-4 pt-2.5">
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
        <TagInput value={tags} onChange={setTags} />
      </div>
    </RichComposer>
  );
};

export default CreateThread;
