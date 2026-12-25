import { memo, useCallback, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { formatFileSize, getAttachmentIcon } from "./core/display";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { storageUrl, giftImageUrl } from "@/utils/storage";
import { apiClient } from "@/integrations/api/client";
import {
  getAttachmentAspectRatio,
  getAttachmentDisplayStyle,
  isAnimatedAttachment,
  parseImageMeta,
  rememberMeasuredAttachmentRatio,
  thumbHashToPlaceholderDataUrl,
  useAttachmentSource,
  useDelayedFlag,
  useLazyVisible,
} from "./attachmentMedia";
import { MessengerLightbox } from "./MessengerLightbox";
import { MessageMediaMosaic } from "./MessageMediaMosaic";
import { AttachmentProgressRing } from "./AttachmentProgressRing";
import { AnimatedBubble, VideoBubble } from "./VideoBubble";
import { chunkAttachments } from "./attachmentAlbum";
import { GiftDetailPanel } from "@/components/GiftDetailPanel";
import { MessengerRichText } from "./MessengerRichText";
import { ShareCard } from "@/components/share/ShareCard";
import { parseShareToken } from "@/components/share/share";
import { VoicePlayer } from "./VoicePlayer";
import { isVoiceAttachment } from "./voice";
import { hasBotCommand } from "./core/botCommands";
import type { Attachment } from "./types";
import { parseStickerPayload } from "./core/stickers";
import { parseRichMessageContent } from "./core/richMessage";
import { RichMessageContent } from "./RichMessageContent";
import type { MessageType } from "./types";

// ─── Gift message (exported for ChatView) ────────────────────────────────────

export interface GiftMessageData {
  giftId: string;
  giftName: string;
  imageUrl: string;
}

export function parseGiftContent(content: string, payload?: Record<string, unknown> | null): GiftMessageData | null {
  if (payload && typeof payload.gift_id === "string" && typeof payload.gift_name === "string") {
    return {
      giftId: payload.gift_id,
      giftName: payload.gift_name,
      imageUrl: typeof payload.image_url === "string" ? payload.image_url : "",
    };
  }
  const match = content.match(/^__GIFT__:(.+?):(.+?):(.*)$/);
  if (!match) return null;
  return { giftId: match[1], giftName: match[2], imageUrl: match[3] };
}

interface GiftDetailItem {
  id: string;
  gift_id: string;
  sender_id?: string;
  recipient_id: string;
  message?: string;
  is_anonymous: boolean;
  created_at: string;
  gift_name?: string;
  gift_image_url?: string;
  gift_price?: number;
  sender_username?: string;
  sender_avatar_url?: string;
  is_upgraded: boolean;
  is_gift_upgradable?: boolean;
  gift_layer_image_url?: string;
  background_layer_image_url?: string;
  symbol_layer_image_url?: string;
  gift_layer_rarity?: number;
  background_layer_rarity?: number;
  symbol_layer_rarity?: number;
}

// Sender avatars live in the public post-images bucket — NOT the gift-layers
// bucket that gift images/upgrade layers use.
const avatarUrl = (url?: string) => {
  if (!url) return null;
  return storageUrl("post-images", url) || url;
};

export function GiftDetailDialog({ giftId, recipientId, open, onOpenChange }: { giftId: string; recipientId: string; open: boolean; onOpenChange: (v: boolean) => void }) {
  const { data: gift } = useQuery({
    queryKey: ["msg-gift-detail", giftId, recipientId],
    queryFn: async (): Promise<GiftDetailItem | null> => {
      // Same client as everything else: auth, credentials and a 401 refresh are
      // handled once instead of in each component.
      const res = await apiClient.request<GiftDetailItem[]>(
        `/api/v1/user_gifts?recipient_id=eq.${recipientId}&limit=50`,
      );
      const items = (res.data ?? []) as GiftDetailItem[];
      return items.find((g) => g.gift_id === giftId) ?? items[0] ?? null;
    },
    staleTime: 5 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
    enabled: open && !!recipientId,
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md p-0 gap-0 overflow-hidden">
        {gift && (
          <GiftDetailPanel
            isUpgraded={gift.is_upgraded}
            isUpgradable={gift.is_gift_upgradable}
            giftLayerImageUrl={gift.gift_layer_image_url}
            backgroundLayerImageUrl={gift.background_layer_image_url}
            symbolLayerImageUrl={gift.symbol_layer_image_url}
            giftLayerRarity={gift.gift_layer_rarity}
            backgroundLayerRarity={gift.background_layer_rarity}
            symbolLayerRarity={gift.symbol_layer_rarity}
            giftImageUrl={giftImageUrl(gift.gift_image_url)}
            giftName={gift.gift_name}
            senderId={gift.sender_id}
            senderUsername={gift.sender_username}
            senderAvatarUrl={avatarUrl(gift.sender_avatar_url)}
            isAnonymous={gift.is_anonymous}
            price={gift.gift_price}
            message={gift.message}
            createdAt={gift.created_at}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

// ─── Main component ──────────────────────────────────────────────────────────

interface MessageContentProps {
  content: string;
  payload?: Record<string, unknown> | null;
  attachments?: Attachment[];
  hasQuotedMessage?: boolean;
  /** Own messages get the primary-tinted voice player. */
  isMine?: boolean;
  /** An incoming voice note started playing (drops the unheard dot). */
  onVoiceListen?: () => void;
  /** Bot chat only: tapping a `/command` in the text sends it immediately. */
  onBotCommand?: (command: string) => void;
  /** Message type (used to recognise canonical rich-message content). */
  messageType?: MessageType;
  messageId?: string;
  /** Bot chat only: callback buttons inside a rich message body. */
  onBotCallback?: (messageId: string, data: string) => void;
  /** Bot chat only: inline-query buttons inside a rich message body. */
  onBotSwitchInline?: (botUsername: string, query: string) => void;
  botUsername?: string;
  /** Invisible inline twin of the time/status pill. It sits at the end of the
   *  text so normal line breaking reserves the pill's exact width — no DOM
   *  measurement, no overlap, no second layout pass. */
  trailingMeta?: ReactNode;
}

function AttachmentView({
  attachment,
  fitToViewport = false,
  isMine = false,
  onVoiceListen,
}: {
  attachment: Attachment;
  fitToViewport?: boolean;
  isMine?: boolean;
  onVoiceListen?: () => void;
}) {
  const meta = useMemo(() => parseImageMeta(attachment), [attachment.meta]);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [mediaReady, setMediaReady] = useState(false);
  // A legacy image may have no derivative metadata. Keep its original out of
  // the message feed; it is fetched only after the lightbox is opened below.
  // Non-image attachments retain their existing direct-preview behavior.
  const shouldLazyLoadPreview = Boolean(meta.preview_key && (fitToViewport || attachment.type === "image"));
  // The optimistic bubble carries the picked file's local object URL: paint it
  // straight away and never ask storage for a row that does not exist yet.
  const localPreviewUrl = attachment.localPreviewUrl ?? null;
  // `local:<id>` is the placeholder URL of a not-yet-uploaded document: there
  // is nothing to fetch, so the authenticated loader stays off.
  const isUnuploadedFile = attachment.url.startsWith("local:");
  // One-way latch: the download starts as the row approaches the viewport and
  // is never aborted when it leaves again — a half-loaded photo the reader is
  // still scrolling toward must not start over.
  const { ref: nearRef, near } = useLazyVisible(Boolean(meta.preview_key) || attachment.type === "video");
  const imageKey = attachment.type === "image" ? meta.preview_key || "" : "";
  const imageEnabled = attachment.type === "image"
    && Boolean(meta.preview_key)
    && (near || !shouldLazyLoadPreview)
    && !localPreviewUrl
    && !isUnuploadedFile;
  const source = useAttachmentSource(attachment, imageKey || attachment.url, imageEnabled);
  const url = attachment.type === "image" ? localPreviewUrl ?? source.url : localPreviewUrl;
  const progress = typeof attachment.uploadProgress === "number" ? attachment.uploadProgress : null;
  const isUploading = progress !== null && progress < 100;
  const [aspectRatio, setAspectRatio] = useState(() => getAttachmentAspectRatio(attachment));
  // Placeholder: instant ThumbHash for new attachments, inline LQIP data URL
  // for legacy ones, nothing otherwise (legacy placeholder box covers it).
  const computedPlaceholder = useMemo(
    () => thumbHashToPlaceholderDataUrl(meta.thumb_hash) ?? meta.lqip ?? null,
    [meta.thumb_hash, meta.lqip],
  );
  // The local object URL is already the picture: a placeholder would only
  // flash over it.
  const placeholder = localPreviewUrl ? null : computedPlaceholder;
  // Reserved box: sized once from the ratio — never reflows when the keyboard
  // or URL bar changes the visual viewport (the old width formula depended on
  // viewportHeight and resized every photo on mobile while typing).
  const displayStyle = useMemo(
    () => getAttachmentDisplayStyle(aspectRatio, { maxWidth: fitToViewport ? 640 : 420 }),
    [aspectRatio, fitToViewport],
  );
  const isVisual = attachment.type === "image" || attachment.type === "video";
  const animated = isAnimatedAttachment(attachment);
  // A download ring only appears if the bytes really take a moment: a cached
  // photo must not flash a spinner for one frame.
  const showDownloadRing = useDelayedFlag(source.loading && !source.ready);
  const handleVideoReady = useCallback(() => setMediaReady(true), []);
  // `source.ready` means "bytes downloaded AND decoded" — the preview can be
  // painted sharp on the spot, no waiting for an onLoad that a lazy, fully
  // transparent <img> may never fire (that was the stuck-blur bug).
  const isReady = attachment.type === "image" ? source.ready || mediaReady : mediaReady;

  const rememberMeasuredRatio = (ratio: number) => {
    if (ratio <= 0 || !Number.isFinite(ratio)) return;
    setAspectRatio(ratio);
    rememberMeasuredAttachmentRatio(attachment, ratio);
  };

  const handleImageLoad = (event: React.SyntheticEvent<HTMLImageElement>) => {
    setMediaReady(true);
    const { naturalWidth, naturalHeight } = event.currentTarget;
    if (naturalWidth > 0 && naturalHeight > 0) {
      rememberMeasuredRatio(naturalWidth / naturalHeight);
    }
  };

  if (isVisual) {
    return (
      <div
        ref={nearRef as React.RefObject<HTMLDivElement>}
        className={`msg-attachment-image${isReady ? " is-loaded" : " is-loading"}${source.instant ? " is-instant" : ""}`}
        style={displayStyle}
        aria-busy={isUploading || !isReady}
      >
        {attachment.type === "image" ? (
          <button type="button" className="msg-attachment-open" onClick={() => setLightboxOpen(true)} aria-label={`Открыть ${attachment.name}`}>
            {placeholder && <img className="msg-attachment-lqip" src={placeholder} alt="" aria-hidden="true" />}
            {url && (
              // Deliberately NOT `loading="lazy"`: these are already-decoded blob
              // URLs we fetched ourselves, and the native hint could withhold
              // `onLoad` for an element that starts at opacity 0.
              <img
                className="msg-attachment-preview"
                src={url}
                alt={attachment.name}
                decoding="async"
                onLoad={handleImageLoad}
                style={{ objectFit: "contain" }}
              />
            )}
            {!url && placeholder && <span className="msg-attachment-loading-shimmer" aria-hidden="true" />}
            {!url && !placeholder && <span className="msg-attachment-legacy-placeholder" aria-hidden="true">Открыть фото</span>}
            {showDownloadRing && <AttachmentProgressRing percent={source.progress} />}
          </button>
        ) : localPreviewUrl ? (
          // Optimistic upload of a clip: the picked file is already on device.
          <video src={localPreviewUrl} muted playsInline preload="metadata" />
        ) : animated ? (
          <AnimatedBubble attachment={attachment} onReady={handleVideoReady} />
        ) : (
          <VideoBubble attachment={attachment} onReady={handleVideoReady} />
        )}
        {isUploading && <AttachmentProgressRing percent={progress} />}
        {lightboxOpen && (
          <MessengerLightbox attachments={[attachment]} initialIndex={0} onClose={() => setLightboxOpen(false)} />
        )}
      </div>
    );
  }

  if (isVoiceAttachment(attachment)) {
    // A voice note gets Telegram's player, not a browser audio bar. It loads
    // its own blob (authenticated + cached), so the `url` computed above is not
    // needed here.
    return (
      <div className="msg-voice">
        <VoicePlayer attachment={attachment} isMine={isMine} onListen={onVoiceListen} />
      </div>
    );
  }

  if (attachment.type === "audio" && url) {
    return (
      <div style={{ marginTop: 4 }}>
        <audio src={url} controls preload="metadata" style={{ maxWidth: 240 }} />
      </div>
    );
  }

  return (
    <a
      href={url || "#"}
      target="_blank"
      rel="noopener noreferrer"
      className="msg-attachment-file"
      aria-busy={isUploading}
      onClick={(event) => {
        if (!url || isUploading) event.preventDefault();
      }}
    >
      <span className="msg-attachment-file-icon">{getAttachmentIcon(attachment.type)}</span>
      <div className="msg-attachment-file-info">
        <div className="msg-attachment-file-name">{attachment.name}</div>
        <div className="msg-attachment-file-size">{formatFileSize(attachment.size)}</div>
      </div>
      {isUploading && <AttachmentProgressRing percent={progress} size={30} inline />}
    </a>
  );
}

export const MessageContent = memo(function MessageContent({
  content, payload, attachments, hasQuotedMessage = false, isMine = false, onVoiceListen, onBotCommand, trailingMeta,
  messageType, messageId, onBotCallback, onBotSwitchInline, botUsername,
}: MessageContentProps) {
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  // Only messages explicitly typed "rich" by the server may render as rich
  // posts: a regular user must not be able to spoof the UI with JSON text.
  const richDoc = useMemo(
    () => (messageType === "rich" ? parseRichMessageContent(content) : null),
    [content, messageType],
  );

  const hasAttachments = attachments && attachments.length > 0;
  // Anything beyond plain text needs the BBCode/link renderer: emoji tokens,
  // formatting tags, bare URLs, or bot slash commands (clickable in bot chats).
  const hasLinks = /https?:\/\//.test(content);
  const hasCommands = Boolean(onBotCommand && hasBotCommand(content));
  const hasRichText = /\[(?:b|i|u|s|spoiler|blur|col|size|url|e)[\]:=]/i.test(content) || hasLinks || hasCommands;
  // Shared posts arrive as a content token or typed payload; they render as a
  // rich card instead of raw token text.
  const share = parseShareToken(content, payload);
  const sticker = parseStickerPayload(payload);
  const visualAttachments = useMemo(
    () => attachments?.filter((attachment) => attachment.type === "image" || attachment.type === "video") ?? [],
    [attachments],
  );
  const mediaBatches = useMemo(() => chunkAttachments(visualAttachments), [visualAttachments]);
  // A caption is part of the photo message: even when it contains a bare link
  // or formatting, an all-visual message keeps Telegram's media layout (photo
  // first, caption under it). Previously `hasLinks` pushed it into the text
  // stack, where the photo shrank below the text like an attachment stub.
  const isMediaMessage = !hasQuotedMessage
    && visualAttachments.length > 0
    && visualAttachments.length === attachments?.length;

  if (share) {
    return (
      <div className="message-content message-content-stack">
        <ShareCard target={share} />
      </div>
    );
  }

  if (sticker) {
    return (
      <div className="message-content message-content-sticker">
        <img
          className="msg-sticker-image"
          src={storageUrl("emojis", sticker.imageUrl) || ""}
          alt={sticker.name}
          draggable={false}
          decoding="async"
        />
      </div>
    );
  }


  if (richDoc) {
    return (
      <div className="message-content message-content-rich">
        <RichMessageContent
          doc={richDoc}
          messageId={messageId}
          onBotCommand={onBotCommand}
          onBotCallback={onBotCallback}
          onBotSwitchInline={onBotSwitchInline}
          botUsername={botUsername}
        />
      </div>
    );
  }

  if (!hasRichText && !hasAttachments) {
    return (
      <p className="message-content message-content-text whitespace-pre-wrap break-words">
        {content}
        {trailingMeta}
      </p>
    );
  }

  const renderedText = <MessengerRichText text={content} onBotCommand={onBotCommand} />;

  if (isMediaMessage) {
    return (
      <>
        <div className={`message-content message-content-media${content.trim() ? " has-caption" : ""}`}>
          {visualAttachments.length === 1 ? (
            <div className="msg-attachments">
              <AttachmentView attachment={visualAttachments[0]} fitToViewport isMine={isMine} />
            </div>
          ) : (
            <div className="msg-media-mosaic-stack">
              {mediaBatches.map((batch, batchIndex) => {
                const offset = batchIndex * 6;
                return (
                  <MessageMediaMosaic
                    key={`${batch[0]?.id ?? batch[0]?.url ?? "batch"}-${batchIndex}`}
                    attachments={batch}
                    onOpen={(index) => setLightboxIndex(offset + index)}
                  />
                );
              })}
            </div>
          )}
          {content.trim() && <div className="message-media-caption">{renderedText}</div>}
        </div>
        {lightboxIndex !== null && (
          <MessengerLightbox
            attachments={visualAttachments}
            initialIndex={lightboxIndex}
            onClose={() => setLightboxIndex(null)}
          />
        )}
      </>
    );
  }

  return (
    <div className="message-content message-content-stack whitespace-pre-wrap break-words">
      {renderedText}
      {trailingMeta}
      {hasAttachments && (
        <div className="msg-attachments">
          {attachments!.map((att, i) => (
            <AttachmentView key={att.id || i} attachment={att} isMine={isMine} onVoiceListen={onVoiceListen} />
          ))}
        </div>
      )}
    </div>
  );
});
