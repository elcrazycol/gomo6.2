import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { isAnimatedAvatarUrl } from "@/components/UserAvatar";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Lightbox, type LightboxItem } from "@/components/Lightbox";
import { ProfileFieldReportMenu } from "@/components/profile/ProfileFieldReportMenu";
import type { AvatarHistoryItem } from "./types";

export interface UsernameDialogProps {
  open: boolean;
  newUsername: string;
  profileUsername: string | undefined;
  onOpenChange: (open: boolean) => void;
  onNewUsernameChange: (value: string) => void;
  onCancel: () => void;
  onSave: () => void;
}

/**
 * Username change dialog, Telegram-style and deliberately sparse: one
 * underlined field with the «@» prefix, one muted rules block, Cancel / Save.
 * No repeated confirmation field and no duplicated explanations.
 */
export function UsernameDialog({
  open,
  newUsername,
  profileUsername,
  onOpenChange,
  onNewUsernameChange,
  onCancel,
  onSave,
}: UsernameDialogProps) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);

  // Focus when the dialog appears (the content unmounts on close).
  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  const value = newUsername.trim();
  const charsValid = /^[a-zA-Z0-9]*$/.test(value);
  const lengthValid = value.length >= 3 && value.length <= 20;
  const changed = value !== (profileUsername ?? "");
  const canSave = value.length > 0 && charsValid && lengthValid && changed;
  const error = !value
    ? null
    : !charsValid
      ? t("error.username_chars")
      : !lengthValid
        ? t("error.username_length")
        : null;

  const submit = () => {
    if (canSave) onSave();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-0 overflow-hidden p-0 [&>button]:hidden sm:max-w-md">
        <DialogHeader className="px-5 pb-0 pt-5 text-left">
          <DialogTitle className="text-lg font-semibold">{t("profile.usernameTitle")}</DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div className="px-5 pt-4">
            <div
              className={cn(
                "flex items-baseline gap-1 border-b pb-1.5 transition-colors",
                error ? "border-destructive" : "border-border/70 focus-within:border-primary",
              )}
            >
              <span className="text-sm text-muted-foreground">@</span>
              <input
                ref={inputRef}
                value={newUsername}
                onChange={(event) => onNewUsernameChange(event.target.value)}
                placeholder={profileUsername ?? "username"}
                maxLength={20}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-label={t("profile.usernameTitle")}
                className="w-full min-w-0 bg-transparent p-0 text-base font-medium text-foreground outline-none placeholder:text-muted-foreground/45"
              />
            </div>
            {error && <p className="mt-1.5 text-xs text-destructive">{error}</p>}
          </div>

          <div className="mt-4 space-y-2.5 bg-foreground/[0.035] px-5 py-4 text-[13px] leading-relaxed text-muted-foreground">
            <p>{t("profile.usernameInfo")}</p>
            <p>{t("profile.usernameRules")}</p>
          </div>

          {/* Bare text buttons: no filled pills. The hover tint is a whisper
              of a rectangle — enough to read as a control, nothing more. */}
          <div className="flex items-center justify-end gap-1.5 px-4 py-3">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-md px-3 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              disabled={!canSave}
              className="rounded-md px-3 py-1.5 text-sm font-medium text-primary transition-colors hover:bg-primary/10 disabled:pointer-events-none disabled:opacity-40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {t("common.save")}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export interface AvatarGalleryDialogProps {
  avatars: AvatarHistoryItem[];
  initialIndex: number;
  canDelete: boolean;
  /** Profile owner's id when a signed-in viewer may report the avatar. */
  reportUserId?: string;
  onClose: () => void;
  onDelete: (avatarId: string) => Promise<void>;
  /** An avatar → photo morph is in flight — the viewer steps aside for the flying
      clone (see components/profile/AvatarMorph). */
  morph?: "open" | "close" | null;
}

/** Full-screen avatar history viewer — reuses the shared media Lightbox
 * (embla carousel, zoom/pan, thumbnails, keyboard) instead of a bespoke
 * gallery. Deletion stays owner-only and is confirmed on top of the viewer. */
export function AvatarGalleryDialog({
  avatars,
  initialIndex,
  canDelete,
  reportUserId,
  onClose,
  onDelete,
  morph,
}: AvatarGalleryDialogProps) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(initialIndex);
  const [resetKey, setResetKey] = useState(0);
  const [confirmIndex, setConfirmIndex] = useState<number | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // The history can shrink from under us after a delete — keep the selection
  // inside the new bounds.
  useEffect(() => {
    setIndex((prev) => Math.min(prev, Math.max(0, avatars.length - 1)));
  }, [avatars.length]);

  const items = useMemo<LightboxItem[]>(
    () =>
      avatars.map((avatar, i) => {
        const animated = avatar.is_animated === true || isAnimatedAvatarUrl(avatar.avatar_url);
        return {
          id: avatar.id,
          url: avatar.avatar_url,
          type: animated ? "video" : "image",
          name: animated ? `avatar-${i + 1}.mp4` : `avatar-${i + 1}.png`,
          ...(animated ? { animated: true, poster: `${avatar.avatar_url}.poster.jpg` } : {}),
        };
      }),
    [avatars],
  );

  if (avatars.length === 0) return null;

  const confirmAvatar = confirmIndex !== null ? avatars[confirmIndex] : null;

  const handleConfirmDelete = async () => {
    if (confirmIndex === null || !canDelete || !confirmAvatar) {
      setConfirmIndex(null);
      return;
    }
    // Deleting the last slide steps back to the new last one; otherwise the
    // selection stays put. The lightbox is remounted so its carousel starts on
    // the adjusted index (the parent reloads the history asynchronously).
    const nextIndex = confirmIndex >= avatars.length - 1 ? Math.max(0, avatars.length - 2) : confirmIndex;
    setIsDeleting(true);
    try {
      await onDelete(confirmAvatar.id);
      if (avatars.length === 1) {
        onClose();
      } else {
        setIndex(nextIndex);
        setResetKey((key) => key + 1);
      }
    } finally {
      setIsDeleting(false);
      setConfirmIndex(null);
    }
  };

  return (
    <>
      <Lightbox
        key={`avatar-gallery-${resetKey}`}
        items={items}
        initialIndex={index}
        bucket="post-images"
        morph={morph}
        onClose={onClose}
        onDeleteItem={canDelete ? (i) => setConfirmIndex(i) : undefined}
        deleteLabel={t("profile.avatarDeleteAction")}
        leadingActions={
          reportUserId ? (
            <ProfileFieldReportMenu
              field="avatar"
              userId={reportUserId}
              fieldLabel="аватар"
              variant="lightbox"
            />
          ) : undefined
        }
      />

      <AlertDialog
        open={confirmIndex !== null}
        onOpenChange={(open) => {
          if (!open && !isDeleting) setConfirmIndex(null);
        }}
      >
        {/* Raised above the fullscreen lightbox (z-index 150 → content 200). */}
        <AlertDialogContent className="z-[200]" overlayClassName="z-[190]">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("profile.avatarDeleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmAvatar?.is_current
                ? t("profile.avatarDeleteCurrent")
                : t("profile.avatarDeleteWarning")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleConfirmDelete}
              className="bg-red-500 hover:bg-red-600"
              disabled={isDeleting}
            >
              {isDeleting ? t("common.deleting") : t("common.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}