import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Palette, Pencil } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ProfileFlairField } from "@/components/profile/ProfileFlair";
import { ProfilePronounsField } from "@/components/profile/ProfilePronouns";
import type { MediaAttachment } from "@/components/editor/media/mediaSchema";
import type { Profile } from "./types";

// Heavy interaction-only components — split into separate chunks so the
// profile page's initial JS is small on mobile. Loaded on first use (edit
// mode) instead of on every visit.
const BioFullscreenEditor = lazy(() =>
  import("@/components/profile/BioFullscreenEditor").then((m) => ({ default: m.BioFullscreenEditor })),
);
const AvatarCropper = lazy(() => import("@/components/AvatarCropper").then((m) => ({ default: m.AvatarCropper })));

export interface ProfileEditPanelProps {
  isOwnProfile: boolean;
  /** Edit mode only: opens the profile studio from the block's bottom-right corner. */
  onOpenStudio?: () => void;
  profile: Profile | null;
  pronouns: string;
  onPronounsChange: (value: string) => void;
  flair: string;
  onFlairChange: (value: string) => void;
  bioAttachments: MediaAttachment[];
  onBioAttachmentsChange: (attachments: MediaAttachment[]) => void;
  bio: string;
  bioJson: unknown;
  bioEditorResetKey: number;
  cropImage: string | null;
  onBioChange: (json: unknown, text: string) => void;
  onCropCancel: () => void;
  onCropComplete: (croppedImage?: Blob) => void;
  /** Save the whole profile and leave edit mode from the fullscreen bio sheet. */
  onSaveAndExit?: () => void | Promise<void>;
}

/** Edit-mode section: pronouns, flair input, bio editor and the avatar crop dialog. */
export function ProfileEditPanel({
  isOwnProfile,
  onOpenStudio,
  profile,
  pronouns,
  onPronounsChange,
  flair,
  onFlairChange,
  bioAttachments,
  onBioAttachmentsChange,
  bio,
  bioJson,
  bioEditorResetKey,
  cropImage,
  onBioChange,
  onCropCancel,
  onCropComplete,
  onSaveAndExit,
}: ProfileEditPanelProps) {
  const { t } = useTranslation();
  const [bioFullscreenOpen, setBioFullscreenOpen] = useState(false);
  const bioPreview = (bio || "").replace(/\s+/g, " ").trim();

  return (
    <div className="relative space-y-4 pb-14">
      <div>
        <Label>{t("profile.about")}</Label>
        <button
          type="button"
          onClick={() => setBioFullscreenOpen(true)}
          title={t("profile.editBio")}
          aria-label={t("profile.editBio")}
          className="group mt-2 flex w-full items-center justify-between gap-3 rounded-xl border border-border/60 bg-muted/20 px-3.5 py-3 text-left transition-colors hover:border-primary/40 hover:bg-muted/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2 block text-sm leading-snug text-foreground/90 [overflow-wrap:anywhere]">
              {bioPreview || t("profile.bioEmpty")}
            </span>
            {bioAttachments.length > 0 && (
              <span className="mt-1 block text-xs text-muted-foreground">
                {t("profile.bioHasMedia")}
              </span>
            )}
          </span>
          <Pencil className="h-4 w-4 shrink-0 text-muted-foreground transition-colors group-hover:text-primary" />
        </button>
        {bioFullscreenOpen && (
          <Suspense fallback={null}>
            <BioFullscreenEditor
              resetKey={bioEditorResetKey}
              contentJson={bioJson}
              legacyContent={bio}
              initialAttachments={bioAttachments}
              onAttachmentsChange={onBioAttachmentsChange}
              onChange={({ json, text }) => {
                onBioChange(json, text);
              }}
              onClose={() => setBioFullscreenOpen(false)}
              onSaveAndExit={onSaveAndExit}
            />
          </Suspense>
        )}
      </div>
      <ProfileFlairField value={flair} onChange={onFlairChange} />
      <ProfilePronounsField value={pronouns} onChange={onPronounsChange} />

      {onOpenStudio && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={onOpenStudio}
          title={t("profile.studio")}
          aria-label={t("profile.studio")}
          className="absolute bottom-0 right-0 h-12 w-12 rounded-xl border border-border/60 bg-background text-muted-foreground shadow-sm transition-colors hover:bg-muted/50 hover:text-foreground"
        >
          <Palette className="h-5 w-5" />
        </Button>
      )}

      {/* Avatar Crop Dialog */}
      <Dialog open={!!cropImage} onOpenChange={onCropCancel}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("profile.avatarCrop")}</DialogTitle>
          </DialogHeader>
          {cropImage && (
            <Suspense fallback={null}>
              <AvatarCropper
                imageSrc={cropImage}
                onCropComplete={onCropComplete}
                onCancel={onCropCancel}
              />
            </Suspense>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}