import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Download, Loader2, Palette, Share2, Smile, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { springFor } from "@/lib/motion";
import { storageUrl } from "@/utils/storage";
import { Gomo6Mark } from "@/components/Gomo6Mark";
import { useEmojiData } from "@/contexts/EmojiDataContext";
import { ProfileQrCard } from "./ProfileQrCard";
import { downloadQrCardImage, qrCardFileName, renderQrCardBlob } from "./downloadQrCard";
import { useQrDataUrl } from "./useQrDataUrl";
import {
  QR_CARD_COLORS,
  profileQrLabel,
  profileQrPayload,
  qrInkColor,
  qrPatternTiles,
  type QrDesign,
  type QrProfileLike,
} from "./qr";

// The picker carries the whole emoji catalogue; it must never ride along in the
// profile bundle. Loaded the first time the smile button is used.
const EmojiPanel = lazy(() => import("@/components/emoji/EmojiPanel").then((m) => ({ default: m.EmojiPanel })));

export interface ProfileQrPageProps {
  profile: QrProfileLike;
  /** The OWNER's design — visitors see exactly this. */
  design: QrDesign;
  /** Only the owner may re-skin the card; a visitor sees their design read-only. */
  canEdit: boolean;
  onDesignChange: (next: QrDesign) => void;
  onClose: () => void;
}

const ROUND_BUTTON =
  "grid h-14 w-14 place-items-center rounded-full border border-border/60 bg-card/80 text-foreground shadow-[0_12px_30px_-12px_rgba(0,0,0,0.55)] backdrop-blur-md transition-transform duration-150 hover:bg-card active:scale-95";
const PILL_BUTTON =
  "grid h-11 w-11 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground";

/**
 * Copy through a temporary textarea + the legacy `copy` command. Kept as a
 * second attempt for embedders that deny the async Clipboard API; returns
 * whether the browser accepted the command.
 */
function copyViaTextarea(text: string): boolean {
  if (typeof document === "undefined" || typeof document.execCommand !== "function") return false;
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "0";
    area.style.left = "0";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    area.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

/**
 * The full-screen QR page itself (Telegram's «QR-код» view). Mounted only while
 * open, which is what lets it read the emoji catalogue and start resolving the
 * owner's wallpaper without any of that work happening on profile mount.
 *
 * The card follows the OWNER's stored design (profile_customization.qr_color /
 * qr_emoji_id): the palette and the emoji picker are shown to the owner only.
 */
export function ProfileQrPage({ profile, design, canEdit, onDesignChange, onClose }: ProfileQrPageProps) {
  const { t } = useTranslation();
  const reduceMotion = useReducedMotion();
  const [colorOpen, setColorOpen] = useState(false);
  const [downloading, setDownloading] = useState(false);
  // Shown only when neither the share sheet nor the clipboard API is usable
  // (embedded browsers may deny both) — the link is then selected for a manual
  // Cmd/Ctrl+C instead of ending in an error toast.
  const [linkFallbackOpen, setLinkFallbackOpen] = useState(false);
  const [shareFile, setShareFile] = useState<File | null>(null);
  const linkInputRef = useRef<HTMLInputElement>(null);
  const emojiTriggerRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const { allEmojis, resolveEmojis } = useEmojiData();

  const payload = useMemo(
    () => profileQrPayload(profile),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [profile.id, profile.public_id],
  );
  const label = useMemo(
    () => profileQrLabel(profile),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [profile.username, profile.display_name],
  );
  const ink = useMemo(() => qrInkColor(design.color), [design.color]);
  const qrSrc = useQrDataUrl(payload, { dark: ink, light: design.color });
  const tiles = useMemo(() => qrPatternTiles(profile.id), [profile.id]);

  // Pre-render the shareable card so «Переслать» can open the system sheet
  // synchronously: an `await` before navigator.share() burns the user
  // activation and the sheet is refused.
  useEffect(() => {
    if (!qrSrc) {
      setShareFile(null);
      return;
    }
    let alive = true;
    renderQrCardBlob({ qrSrc, background: design.color, ink, label })
      .then((blob) => {
        if (alive) setShareFile(new File([blob], qrCardFileName(label), { type: "image/png" }));
      })
      .catch(() => {
        /* the link share path still works */
      });
    return () => {
      alive = false;
    };
  }, [design.color, ink, label, qrSrc]);

  // Focus/select the fallback link the moment it appears.
  useEffect(() => {
    if (!linkFallbackOpen) return;
    linkInputRef.current?.focus();
    linkInputRef.current?.select();
  }, [linkFallbackOpen]);

  // Resolve the owner's wallpaper emoji by id — the same public catalogue path
  // nicknames use, so a visitor of any profile sees it.
  const emoji = design.emojiId ? allEmojis.get(design.emojiId) : undefined;
  useEffect(() => {
    if (design.emojiId && !emoji) resolveEmojis([design.emojiId]);
  }, [design.emojiId, emoji, resolveEmojis]);
  const emojiUrl = emoji ? storageUrl("emojis", emoji.image_url) : null;

  // Modal plumbing: lock the page behind, close on Escape, take focus.
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    pageRef.current?.focus();
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  const handleShare = useCallback(async () => {
    // 1. The system share sheet, called with no preceding await so the click's
    //    user activation is still valid (a canvas render before share() is what
    //    made Chromium refuse it).
    if (typeof navigator.share === "function") {
      const canShareFiles = (navigator as Navigator & { canShare?: (data: ShareData) => boolean }).canShare;
      const data: ShareData = shareFile && canShareFiles?.({ files: [shareFile] })
        ? { files: [shareFile], title: label, text: payload }
        : { title: label, text: label, url: payload };
      try {
        await navigator.share(data);
        return;
      } catch (error) {
        if ((error as Error)?.name === "AbortError") return;
        // Denied/unavailable — fall through to copying.
      }
    }

    // 2. Async clipboard (needs focus + permission).
    try {
      await navigator.clipboard.writeText(payload);
      toast.success(t("profile.qrLinkCopied"));
      return;
    } catch {
      // fall through
    }

    // 3. Legacy copy command (works in some embedders where the async API is
    //    blocked).
    if (copyViaTextarea(payload)) {
      toast.success(t("profile.qrLinkCopied"));
      return;
    }

    // 4. Nothing programmatic is allowed here: show the link, pre-selected.
    setLinkFallbackOpen(true);
  }, [label, payload, shareFile, t]);

  const handleDownload = useCallback(async () => {
    if (!qrSrc || downloading) return;
    setDownloading(true);
    try {
      await downloadQrCardImage({ qrSrc, background: design.color, ink, label });
    } catch {
      toast.error(t("profile.qrDownloadError"));
    } finally {
      setDownloading(false);
    }
  }, [design.color, downloading, ink, label, qrSrc, t]);

  return (
    <motion.div
      ref={pageRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={t("profile.qrTitle")}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: reduceMotion ? 0 : 0.2 }}
      className="fixed inset-0 z-[90] flex flex-col overflow-hidden bg-background text-foreground outline-none"
    >
      {/* Wallpaper — the owner's custom emoji, otherwise the brand mark. */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        {tiles.map((tile, index) =>
          emojiUrl ? (
            <img
              key={index}
              src={emojiUrl}
              alt=""
              draggable={false}
              className="absolute select-none object-contain"
              style={{
                left: `${tile.left}%`,
                top: `${tile.top}%`,
                width: tile.size,
                height: tile.size,
                transform: `translate(-50%, -50%) rotate(${tile.rotate}deg)`,
                opacity: 0.34 + tile.jitter * 0.22,
              }}
            />
          ) : (
            <span
              key={index}
              className="absolute text-foreground"
              style={{
                left: `${tile.left}%`,
                top: `${tile.top}%`,
                width: tile.size,
                height: tile.size,
                transform: `translate(-50%, -50%) rotate(${tile.rotate}deg)`,
                opacity: 0.045 + tile.jitter * 0.05,
              }}
            >
              <Gomo6Mark className="h-full w-full" />
            </span>
          ),
        )}
        {/* Keeps the card readable over a busy wallpaper. */}
        <div className="absolute inset-0 bg-gradient-to-b from-background/40 via-background/10 to-background/75" />
      </div>

      <header className="relative z-10 flex items-center justify-between gap-3 p-3 sm:p-4">
        <button
          type="button"
          onClick={onClose}
          aria-label={t("profile.qrClose")}
          title={t("profile.qrClose")}
          className="grid h-11 w-11 place-items-center rounded-full border border-border/60 bg-card/70 text-foreground backdrop-blur-md transition-colors hover:bg-card"
        >
          <X className="h-5 w-5" />
        </button>
        <span className="pr-1 text-sm font-semibold text-muted-foreground">{t("profile.qrTitle")}</span>
      </header>

      <div className="relative z-10 flex min-h-0 flex-1 flex-col items-center justify-center gap-4 overflow-y-auto px-6 py-3">
        <motion.div
          // Shrinks on short/landscape viewports so the toolbar never leaves
          // the screen; the area scrolls as the last resort.
          className="shrink-0"
          style={{ width: "min(78vw, 286px, 64vh)" }}
          initial={reduceMotion ? false : { opacity: 0, scale: 0.92, y: 14 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={reduceMotion ? undefined : { opacity: 0, scale: 0.96 }}
          transition={springFor("pop", reduceMotion)}
        >
          <ProfileQrCard src={qrSrc} label={label} background={design.color} ink={ink} />
        </motion.div>
        <p
          className={cn(
            "max-w-[19rem] rounded-full bg-background/55 px-3 py-1 text-center text-xs leading-relaxed text-muted-foreground backdrop-blur-sm transition-opacity",
            colorOpen && "opacity-0",
          )}
        >
          {t("profile.qrHint")}
        </p>
      </div>

      <div className="relative z-10 flex flex-col items-center gap-2 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2">
        {linkFallbackOpen && (
          <div className="w-full max-w-sm rounded-2xl border border-border/60 bg-card/95 p-3 shadow-2xl backdrop-blur-xl">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                {t("profile.qrLinkTitle")}
              </span>
              <button
                type="button"
                onClick={() => setLinkFallbackOpen(false)}
                aria-label={t("profile.qrClose")}
                className="grid h-6 w-6 place-items-center rounded-full text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <input
              ref={linkInputRef}
              readOnly
              value={payload}
              onFocus={(event) => event.currentTarget.select()}
              data-testid="profile-qr-link-input"
              className="w-full rounded-lg border border-border/60 bg-background px-2 py-1.5 text-xs text-foreground"
            />
            <p className="mt-1.5 text-[11px] leading-snug text-muted-foreground">{t("profile.qrLinkManual")}</p>
          </div>
        )}
        <div className="flex items-center justify-center gap-3">
        <button
          type="button"
          onClick={handleShare}
          data-testid="profile-qr-share"
          title={t("profile.qrShare")}
          aria-label={t("profile.qrShare")}
          className={ROUND_BUTTON}
        >
          <Share2 className="h-5 w-5" />
        </button>

        {/* Re-skinning is the owner's privilege — a visitor sees their design. */}
        {canEdit && (
          <div className="relative flex items-center gap-1 rounded-full border border-border/60 bg-card/85 p-1.5 shadow-lg backdrop-blur-md">
            <button
              type="button"
              onClick={() => setColorOpen((value) => !value)}
              aria-pressed={colorOpen}
              title={t("profile.qrColor")}
              aria-label={t("profile.qrColor")}
              className={cn(PILL_BUTTON, colorOpen && "bg-foreground/5 text-foreground")}
            >
              <Palette className="h-5 w-5" />
            </button>

            <Suspense fallback={<span className={PILL_BUTTON}><Smile className="h-5 w-5" /></span>}>
              <EmojiPanel
                closeOnSelect
                title={t("profile.qrEmoji")}
                triggerRef={emojiTriggerRef}
                triggerClassName="inline-flex"
                triggerAriaLabel={t("profile.qrEmoji")}
                onEmojiSelect={(choice) => {
                  onDesignChange({ ...design, emojiId: choice.emojiId });
                  setColorOpen(false);
                }}
              >
                <button
                  type="button"
                  title={t("profile.qrEmoji")}
                  onClick={() => setColorOpen(false)}
                  className={PILL_BUTTON}
                >
                  {emojiUrl ? (
                    <img src={emojiUrl} alt="" className="h-6 w-6 object-contain" draggable={false} />
                  ) : (
                    <Smile className="h-5 w-5" />
                  )}
                </button>
              </EmojiPanel>
            </Suspense>

            {design.emojiId && (
              <button
                type="button"
                onClick={() => onDesignChange({ ...design, emojiId: null })}
                title={t("profile.qrClearEmoji")}
                aria-label={t("profile.qrClearEmoji")}
                className={PILL_BUTTON}
              >
                <X className="h-4 w-4" />
              </button>
            )}

            <AnimatePresence>
              {colorOpen && (
                <motion.div
                  initial={reduceMotion ? false : { opacity: 0, y: 8, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.96 }}
                  transition={{ duration: reduceMotion ? 0 : 0.16 }}
                  style={{ translate: "-50% 0" }}
                  className="absolute bottom-full left-1/2 mb-3 w-[15.5rem] rounded-2xl border border-border/60 bg-card/95 p-2.5 shadow-2xl backdrop-blur-xl"
                >
                  <p className="px-1 pb-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                    {t("profile.qrColorTitle")}
                  </p>
                  <div className="grid grid-cols-5 gap-2">
                    {QR_CARD_COLORS.map((color) => (
                      <button
                        key={color}
                        type="button"
                        onClick={() => onDesignChange({ ...design, color })}
                        aria-label={color}
                        aria-pressed={design.color === color}
                        className={cn(
                          "h-9 w-9 rounded-full border border-black/10 transition-transform duration-150 hover:scale-105",
                          design.color === color && "ring-2 ring-foreground ring-offset-2 ring-offset-card",
                        )}
                        style={{ backgroundColor: color }}
                      />
                    ))}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        )}

        <button
          type="button"
          onClick={handleDownload}
          disabled={!qrSrc || downloading}
          data-testid="profile-qr-download"
          title={t("profile.qrDownload")}
          aria-label={t("profile.qrDownload")}
          className={cn(ROUND_BUTTON, (!qrSrc || downloading) && "cursor-not-allowed opacity-60")}
        >
          {downloading ? <Loader2 className="h-5 w-5 animate-spin" /> : <Download className="h-5 w-5" />}
        </button>
        </div>
      </div>
    </motion.div>
  );
}
