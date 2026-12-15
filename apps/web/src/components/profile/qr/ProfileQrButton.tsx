import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { QrCode } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { api } from "@/integrations/api/compat";
import { cn } from "@/lib/utils";
import { dispatchProfileCacheInvalidate } from "@/utils/profileCustomization";
import { ProfileQrDialog } from "./ProfileQrDialog";
import { qrDesignFromCustomization, type QrCustomizationLike, type QrDesign, type QrProfileLike } from "./qr";

export interface ProfileQrButtonProps {
  profile: QrProfileLike;
  /** The profile's public customization — carries the owner's saved QR skin. */
  customization?: QrCustomizationLike | null;
  /** The owner may change the design; visitors only see it. */
  isOwnProfile?: boolean;
  className?: string;
}

/**
 * QR design state + owner-only persistence. Split out so the profile header can
 * open the same dialog from its «⋯» menu instead of rendering a separate button.
 */
export function useQrDesign(
  profile: QrProfileLike,
  customization: QrCustomizationLike | null | undefined,
  isOwnProfile: boolean,
) {
  const { t } = useTranslation();
  const [design, setDesign] = useState<QrDesign>(() => qrDesignFromCustomization(customization));

  // The profile row can be re-read while the dialog stays mounted (privacy,
  // another tab's edit, the page's own reload) — follow the server.
  const ownerColor = customization?.qr_color ?? null;
  const ownerEmojiId = customization?.qr_emoji_id ?? null;
  useEffect(() => {
    setDesign(qrDesignFromCustomization({ qr_color: ownerColor, qr_emoji_id: ownerEmojiId }));
  }, [ownerColor, ownerEmojiId]);

  const handleDesignChange = useCallback(
    async (next: QrDesign) => {
      if (!isOwnProfile) return;
      const previous = design;
      setDesign(next);
      try {
        const { error } = await api.from("profile_customization").upsert({
          user_id: profile.id,
          qr_color: next.color,
          qr_emoji_id: next.emojiId,
        });
        if (error) throw error;
        dispatchProfileCacheInvalidate(profile.id);
      } catch (error) {
        setDesign(previous);
        toast.error(t("profile.qrSaveError"));
        console.error(error);
      }
    },
    [design, isOwnProfile, profile.id, t],
  );

  return { design, handleDesignChange };
}

/**
 * Trigger for the QR page plus the owner-only persistence of its design.
 *
 * The skin lives on the profile (profile_customization.qr_color / qr_emoji_id),
 * so a visitor sees the owner's card. The owner's picks are saved immediately —
 * optimistic, rolled back with a toast if the write fails — and the profile
 * caches are invalidated so the next visit (and every other viewer) reads the
 * new value.
 */
export function ProfileQrButton({ profile, customization, isOwnProfile = false, className }: ProfileQrButtonProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { design, handleDesignChange } = useQrDesign(profile, customization, isOwnProfile);

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={() => setOpen(true)}
        title={t("profile.qrButton")}
        aria-label={t("profile.qrButton")}
        data-testid="profile-qr-button"
        className={cn(
          "h-9 w-9 shrink-0 rounded-xl text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary",
          className,
        )}
      >
        <QrCode className="h-4 w-4" />
      </Button>
      <ProfileQrDialog
        open={open}
        onClose={() => setOpen(false)}
        profile={profile}
        design={design}
        canEdit={isOwnProfile}
        onDesignChange={handleDesignChange}
      />
    </>
  );
}
