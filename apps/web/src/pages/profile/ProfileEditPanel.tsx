import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Palette } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ProfileFlairField } from "@/components/profile/ProfileFlair";
import type { MediaAttachment } from "@/components/editor/media/mediaSchema";
import type { Profile } from "./types";

// Heavy interaction-only components — split into separate chunks so the
// profile page's initial JS is small on mobile. Loaded on first use (edit
// mode) instead of on every visit.
const BioEditor = lazy(() =>
  import("@/components/profile/BioEditor").then((m) => ({ default: m.BioEditor })),
);
const AvatarCropper = lazy(() => import("@/components/AvatarCropper").then((m) => ({ default: m.AvatarCropper })));

export interface ProfileEditPanelProps {
  isOwnProfile: boolean;
  /** Edit mode only: opens the profile studio (icon-only, above «О себе»). */
  onOpenStudio?: () => void;
  profile: Profile | null;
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
}

/** Edit-mode section: flair input, bio editor and the avatar crop dialog. */
export function ProfileEditPanel({
  isOwnProfile,
  onOpenStudio,
  profile,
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
}: ProfileEditPanelProps) {
  const { t } = useTranslation();

  return (
    <div className="space-y-4">
      {onOpenStudio && (
        <div className="flex items-center">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onOpenStudio}
            title={t("profile.studio")}
            aria-label={t("profile.studio")}
            className="h-9 w-9 rounded-lg text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary"
          >
            <Palette className="h-4 w-4" />
          </Button>
        </div>
      )}
      <ProfileFlairField value={flair} onChange={onFlairChange} />
      <div>
        <Label>{t("profile.about")}</Label>
        <Suspense fallback={null}>
          <BioEditor
            resetKey={bioEditorResetKey}
            contentJson={bioJson}
            legacyContent={bio}
            initialAttachments={bioAttachments}
            onAttachmentsChange={onBioAttachmentsChange}
            onChange={({ json, text }) => {
              onBioChange(json, text);
            }}
          />
        </Suspense>
      </div>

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