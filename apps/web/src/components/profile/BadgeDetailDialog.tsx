import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Award, ExternalLink, Sparkles, Star } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/integrations/api/compat";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { getIntlLanguage } from "@/i18n/dateLocale";
import { dispatchProfileCacheInvalidate } from "@/utils/profileCustomization";
import { badgeRef, formatOwnerShare, trophyDescription, trophyName, type Trophy } from "@/utils/trophies";
import { BadgeFace, perkLines } from "./BadgeFace";

export interface BadgeDetailDialogProps {
  trophy: Trophy | null;
  onClose: () => void;
  userId: string;
  isOwnProfile: boolean;
  /** Profile reference of the currently pinned featured badge. */
  featuredRef: string;
  /** Called immediately after a successful save, before the cache refresh. */
  onFeaturedSaved?: (ref: string) => void;
}

/** Detail modal shared by the profile badge wall and the top profile showcase. */
export function BadgeDetailDialog({
  trophy,
  onClose,
  userId,
  isOwnProfile,
  featuredRef,
  onFeaturedSaved,
}: BadgeDetailDialogProps) {
  const { t } = useTranslation();
  const [savingRef, setSavingRef] = useState<string | null>(null);

  if (!trophy) return null;

  const selectedIsFeatured = badgeRef(trophy) === featuredRef;
  const selectedName = trophyName(t, trophy);
  const selectedDescription = trophyDescription(t, trophy);
  const selectedPerks = perkLines(trophy.perks, t);
  const selectedShare = formatOwnerShare(trophy.ownerShare, getIntlLanguage());
  const selectedDate = trophy.grantedAt || trophy.unlockedAt;
  const parsedDate = selectedDate ? new Date(selectedDate) : null;
  const dateLabel =
    parsedDate && !Number.isNaN(parsedDate.getTime())
      ? parsedDate.toLocaleDateString(getIntlLanguage(), { day: "numeric", month: "long", year: "numeric" })
      : "";
  const evidenceUrl = trophy.evidenceUrl || "";
  const safeEvidenceUrl = /^(https?:\/\/|\/)/.test(evidenceUrl) ? evidenceUrl : "";

  const saveFeatured = async (ref: string) => {
    setSavingRef(ref || "unfeatured");
    try {
      const { error } = await api.from("profile_customization").upsert({
        user_id: userId,
        featured_badge: ref,
      });
      if (error) throw error;
      // Paint the new featured badge immediately; the cache refresh below
      // confirms the same value from the server without a flicker.
      onFeaturedSaved?.(ref);
      dispatchProfileCacheInvalidate(userId);
      toast.success(t("profile.featuredBadgeSaved"));
      onClose();
    } catch (error) {
      console.error("Failed to save featured badge:", error);
      toast.error(t("profile.featuredBadgeError"));
    } finally {
      setSavingRef(null);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader className="items-center text-center sm:items-center sm:text-center">
          <BadgeFace trophy={trophy} size="featured" className="mb-1 w-28" />
          <DialogTitle>{selectedName}</DialogTitle>
          {selectedDescription && <DialogDescription>{selectedDescription}</DialogDescription>}
        </DialogHeader>

        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              {trophy.kind === "award" ? <Award className="h-3.5 w-3.5" /> : <Sparkles className="h-3.5 w-3.5" />}
              {trophy.kind === "award" ? t("profile.badgeKindAward") : t("profile.badgeKindMilestone")}
            </span>
            {selectedShare && (
              <span>{t("profile.badgeRarity", { percent: selectedShare })}</span>
            )}
            {dateLabel && <span>{dateLabel}</span>}
          </div>

          {selectedPerks.length > 0 && (
            <div className="rounded-lg border border-primary/25 bg-primary/5 p-3 text-primary">
              {selectedPerks.map((line) => (
                <p key={line} className="text-xs font-medium">{line}</p>
              ))}
            </div>
          )}

          {trophy.kind === "award" && (trophy.grantedByUsername || trophy.reason) && (
            <div className="rounded-lg border border-border bg-muted/40 p-3 text-xs">
              {trophy.reason && <p className="italic text-foreground/80">«{trophy.reason}»</p>}
              {trophy.grantedByUsername && (
                <p className="mt-1 text-muted-foreground">
                  {t("achievements.grantedBy")} @{trophy.grantedByUsername}
                </p>
              )}
            </div>
          )}

          {safeEvidenceUrl && (
            <a
              href={safeEvidenceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              {t("profile.badgeEvidence")}
            </a>
          )}

          {isOwnProfile && (
            <Button
              type="button"
              variant={selectedIsFeatured ? "outline" : "default"}
              className="w-full"
              disabled={savingRef !== null}
              onClick={() => void saveFeatured(selectedIsFeatured ? "" : badgeRef(trophy))}
            >
              <Star className={cn("mr-1.5 h-4 w-4", selectedIsFeatured && "fill-current")} />
              {selectedIsFeatured ? t("profile.unfeatureBadge") : t("profile.makeFeatured")}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
