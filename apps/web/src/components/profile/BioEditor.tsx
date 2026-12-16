import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Paperclip } from "lucide-react";
import { toast } from "sonner";
import { apiClient } from "@/integrations/api/client";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { InkButton } from "@/components/ui/ink-bar";
import { GomoRichEditor, type GomoRichEditorHandle } from "@/components/GomoRichEditor";
import { mediaExtensions } from "@/components/editor/media/mediaExtensions";
import { createSlashCommand } from "@/components/editor/slash/slashCommands";
import { insertLinkCard } from "@/components/editor/link/linkCommands";
import { insertSpoilerBlock } from "@/components/editor/spoiler/spoilerCommands";
import { insertYouTubeEmbed } from "@/components/editor/youtube/youtubeCommands";
import { parseYouTubeId } from "@/components/editor/youtube/youtubeSchema";
import { isCardableUrl, linkHost } from "@/components/editor/link/linkCardSchema";
import { MediaAttachmentsProvider } from "@/components/editor/media/mediaViewContext";
import { MediaEditorProvider } from "@/components/editor/media/mediaEditorContext";
import {
  countMediaNodes as countEditorMediaNodes,
  insertMediaGroupWithPlaceholders,
  insertUploadPlaceholders,
  replaceUploadPlaceholder,
  updateUploadPlaceholder,
} from "@/components/editor/media/mediaCommands";
import {
  MAX_MEDIA_NODES,
  ensureAttachmentIds,
  mediaBlockAttrsFromAttachment,
  naturalWidthPercent,
  makeUploadId,
  type MediaAttachment,
  type MediaKind,
} from "@/components/editor/media/mediaSchema";
import { uploadAttachments } from "@/utils/mediaUpload";

export interface BioEditorProps {
  contentJson?: unknown;
  legacyContent?: string | null;
  resetKey?: string | number;
  initialAttachments?: MediaAttachment[];
  onAttachmentsChange: (attachments: MediaAttachment[]) => void;
  onChange: (value: { json: unknown; text: string }) => void;
}

const previewKind = (file: File): MediaKind => {
  if (file.type.startsWith("image/")) return "image";
  if (file.type.startsWith("video/")) return "video";
  if (file.type.startsWith("audio/")) return "audio";
  return "file";
};

const BIO_MEDIA_BUCKET = "content";

/**
 * Rich profile-bio editor: the same media blocks, slash commands (`/`), link
 * cards, spoilers, YouTube embeds and drag/drop uploads as regular posts, with
 * per-paragraph alignment enabled and the centered default.
 */
export function BioEditor({
  contentJson,
  legacyContent,
  resetKey,
  initialAttachments,
  onAttachmentsChange,
  onChange,
}: BioEditorProps) {
  const editorRef = useRef<GomoRichEditorHandle>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [attachments, setAttachmentsState] = useState<MediaAttachment[]>(() =>
    ensureAttachmentIds(initialAttachments ?? []),
  );
  useEffect(() => {
    onAttachmentsChange(attachments);
  }, [attachments, onAttachmentsChange]);
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState("");
  const [linkLoading, setLinkLoading] = useState(false);
  const [spoilerDialogOpen, setSpoilerDialogOpen] = useState(false);
  const [spoilerLabelDraft, setSpoilerLabelDraft] = useState("");
  const [youtubeDialogOpen, setYoutubeDialogOpen] = useState(false);
  const [youtubeUrl, setYoutubeUrl] = useState("");
  const [uploadingCount, setUploadingCount] = useState(0);

  const setAttachments = useCallback(
    (updater: (prev: MediaAttachment[]) => MediaAttachment[]) => {
      setAttachmentsState(updater);
    },
    [],
  );

  const editorExtensions = useMemo(
    () => [
      ...mediaExtensions,
      createSlashCommand({
        requestMedia: () => fileInputRef.current?.click(),
        requestLinkCard: () => setLinkDialogOpen(true),
        requestSpoiler: () => setSpoilerDialogOpen(true),
        requestYouTube: () => setYoutubeDialogOpen(true),
      }),
    ],
    [],
  );

  const replaceAttachment = useCallback(
    async (attachmentId: string, file: File): Promise<MediaAttachment | null> => {
      try {
        const [uploaded] = await uploadAttachments([file], BIO_MEDIA_BUCKET);
        const attachment = ensureAttachmentIds([uploaded])[0];
        setAttachments((prev) => prev.map((att) => (att.id === attachmentId ? attachment : att)));
        return attachment;
      } catch (error) {
        console.error("Bio media replace failed", error);
        toast.error("Не удалось заменить файл");
        return null;
      }
    },
    [setAttachments],
  );

  const runUploads = useCallback(
    async (
      editor: NonNullable<ReturnType<GomoRichEditorHandle["getEditor"]>>,
      pending: Array<{ uploadId: string; file: File }>,
    ) => {
      for (const item of pending) {
        if (editor.isDestroyed) return;
        setUploadingCount((n) => n + 1);
        try {
          const [uploaded] = await uploadAttachments([item.file], BIO_MEDIA_BUCKET, (progress) => {
            if (editor.isDestroyed) return;
            updateUploadPlaceholder(editor, item.uploadId, {
              percent: progress.percent,
              phase: progress.phase ?? "upload",
            });
          });
          if (editor.isDestroyed) return;
          const attachment = ensureAttachmentIds([uploaded])[0];
          const containerWidth = editor.view.dom.clientWidth || 640;
          const attrs = mediaBlockAttrsFromAttachment(attachment, {
            width: naturalWidthPercent(attachment, containerWidth),
          });
          if (replaceUploadPlaceholder(editor, item.uploadId, attrs)) {
            setAttachments((prev) => [...prev, attachment]);
          }
        } catch (error) {
          console.error("Bio media upload failed", error);
          if (!editor.isDestroyed) {
            updateUploadPlaceholder(editor, item.uploadId, {
              error: "Не удалось загрузить",
              phase: "done",
            });
          }
          toast.error("Не удалось загрузить файл");
        } finally {
          setUploadingCount((n) => Math.max(0, n - 1));
        }
      }
    },
    [setAttachments],
  );

  const uploadFiles = useCallback(
    (files: File[], at?: number | null) => {
      const editor = editorRef.current?.getEditor();
      if (!editor || files.length === 0) return;
      const freeSlots = MAX_MEDIA_NODES - countEditorMediaNodes(editor);
      if (freeSlots <= 0) {
        toast.error(`Максимум ${MAX_MEDIA_NODES} медиа в био`);
        return;
      }
      const chosen = files.slice(0, freeSlots);
      if (chosen.length < files.length) {
        toast.error(`Максимум ${MAX_MEDIA_NODES} медиа в био`);
      }
      const pending = chosen.map((file) => ({
        uploadId: makeUploadId(),
        kind: previewKind(file),
        name: file.name,
      }));
      if (pending.length > 1) {
        insertMediaGroupWithPlaceholders(editor, pending, at ?? undefined);
      } else {
        insertUploadPlaceholders(editor, pending, at ?? undefined);
      }
      void runUploads(
        editor,
        pending.map((item, index) => ({ uploadId: item.uploadId, file: chosen[index] })),
      );
    },
    [runUploads],
  );

  const handleFiles = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    uploadFiles(files, null);
  };

  const insertSlashCommand = useCallback(() => {
    editorRef.current?.insertText("/");
  }, []);

  const handleCreateLinkCard = async () => {
    const editor = editorRef.current?.getEditor();
    const raw = linkUrl.trim();
    if (!editor || !raw) return;
    if (!isCardableUrl(raw)) {
      toast.error("Вставьте ссылку, начинающуюся с http(s)://");
      return;
    }
    setLinkLoading(true);
    try {
      type LinkPreviewData = { url?: string; title?: string; description?: string; image?: string; site_name?: string };
      const response = await apiClient.rawRequest<{ data?: LinkPreviewData }>("/api/v1/link-preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: raw }),
      });
      const payload = Array.isArray(response) ? response[0] : response;
      const data = payload?.data ?? {};
      insertLinkCard(editor, {
        url: data.url || raw,
        title: data.title || raw,
        description: data.description || "",
        image: data.image || null,
        siteName: data.site_name || linkHost(raw),
      });
      toast.success("Карточка добавлена");
    } catch (error) {
      console.error("link preview failed", error);
      insertLinkCard(editor, { url: raw, title: raw, description: "", image: null, siteName: linkHost(raw) });
      toast.message("Предпросмотр недоступен — добавили обычную ссылку");
    } finally {
      setLinkLoading(false);
      setLinkDialogOpen(false);
      setLinkUrl("");
    }
  };

  const handleCreateSpoiler = () => {
    const editor = editorRef.current?.getEditor();
    if (!editor) return;
    insertSpoilerBlock(editor, spoilerLabelDraft);
    setSpoilerDialogOpen(false);
    setSpoilerLabelDraft("");
  };

  const handleCreateYouTube = () => {
    const editor = editorRef.current?.getEditor();
    if (!editor) return;
    const videoId = parseYouTubeId(youtubeUrl);
    if (!videoId) {
      toast.error("Не удалось распознать ссылку на YouTube");
      return;
    }
    insertYouTubeEmbed(editor, videoId);
    setYoutubeDialogOpen(false);
    setYoutubeUrl("");
  };

  const uploading = uploadingCount > 0;

  return (
    <div>
      <MediaAttachmentsProvider value={{ attachments, inlineMedia: true, galleryKey: "bio-edit" }}>
        <MediaEditorProvider value={{ replaceAttachment, canAddMore: true }}>
          <GomoRichEditor
            ref={editorRef}
            resetKey={resetKey}
            contentJson={contentJson}
            legacyContent={legacyContent}
            onChange={onChange}
            placeholder=""
            minHeightClassName="min-h-[120px]"
            extraExtensions={editorExtensions}
            enableTextAlign
            defaultTextAlign="center"
            enableMediaDrop
            onFilesDropped={(files, pos) => uploadFiles(files, pos)}
            onFilesPasted={(files, pos) => uploadFiles(files, pos)}
          />
        </MediaEditorProvider>
      </MediaAttachmentsProvider>

      <div className="mt-2 flex items-center gap-1">
        <InkButton
          title="Добавить изображение"
          aria-label="Добавить изображение"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => fileInputRef.current?.click()}
        >
          {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Paperclip className="h-4 w-4" />}
        </InkButton>
        <InkButton
          title="Команды (/)"
          aria-label="Открыть меню команд"
          onMouseDown={(event) => event.preventDefault()}
          onClick={insertSlashCommand}
        >
          <span aria-hidden="true" className="text-[19px] font-bold leading-none">
            /
          </span>
        </InkButton>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          data-testid="bio-media-file-input"
          onChange={handleFiles}
        />
        <span className="ml-1 text-[11px] text-muted-foreground">
          Картинки, галереи и команды «/»
        </span>
      </div>

      <Dialog open={linkDialogOpen} onOpenChange={(open) => { if (!linkLoading) setLinkDialogOpen(open); }}>
        <DialogContent className="z-[80] w-[calc(100vw-2rem)] max-w-sm !gap-0 !p-0 border-border/60 bg-background">
          <div className="border-b border-border/60 px-4 py-3 pr-10 text-sm font-medium">Ссылка-карточка</div>
          <div className="px-4 py-4">
            <Input
              autoFocus
              className="h-9 focus-visible:ring-1 focus-visible:ring-primary/40 focus-visible:ring-offset-0"
              value={linkUrl}
              onChange={(event) => setLinkUrl(event.target.value)}
              placeholder="https://…"
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void handleCreateLinkCard();
                }
              }}
            />
          </div>
          <div className="flex justify-end border-t border-border/60 px-2 py-1.5">
            <button
              type="button"
              onClick={() => void handleCreateLinkCard()}
              disabled={linkLoading || !linkUrl.trim()}
              className="rounded px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
            >
              {linkLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Добавить"}
            </button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={spoilerDialogOpen} onOpenChange={setSpoilerDialogOpen}>
        <DialogContent className="z-[80] w-[calc(100vw-2rem)] max-w-sm !gap-0 !p-0 border-border/60 bg-background">
          <div className="border-b border-border/60 px-4 py-3 pr-10 text-sm font-medium">Спойлер</div>
          <div className="px-4 py-4">
            <Input
              autoFocus
              className="h-9 focus-visible:ring-1 focus-visible:ring-primary/40 focus-visible:ring-offset-0"
              value={spoilerLabelDraft}
              onChange={(event) => setSpoilerLabelDraft(event.target.value)}
              placeholder="Текст на спойлере"
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  handleCreateSpoiler();
                }
              }}
            />
          </div>
          <div className="flex justify-end border-t border-border/60 px-2 py-1.5">
            <button
              type="button"
              onClick={handleCreateSpoiler}
              className="rounded px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
            >
              Добавить
            </button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={youtubeDialogOpen} onOpenChange={setYoutubeDialogOpen}>
        <DialogContent className="z-[80] w-[calc(100vw-2rem)] max-w-sm !gap-0 !p-0 border-border/60 bg-background">
          <div className="border-b border-border/60 px-4 py-3 pr-10 text-sm font-medium">YouTube</div>
          <div className="px-4 py-4">
            <Input
              autoFocus
              className="h-9 focus-visible:ring-1 focus-visible:ring-primary/40 focus-visible:ring-offset-0"
              value={youtubeUrl}
              onChange={(event) => setYoutubeUrl(event.target.value)}
              placeholder="https://youtu.be/…"
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  handleCreateYouTube();
                }
              }}
            />
          </div>
          <div className="flex justify-end border-t border-border/60 px-2 py-1.5">
            <button
              type="button"
              onClick={handleCreateYouTube}
              disabled={!youtubeUrl.trim()}
              className="rounded px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
            >
              Добавить
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default BioEditor;
