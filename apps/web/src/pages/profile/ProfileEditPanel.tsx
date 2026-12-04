import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { Profile } from "./types";

// Heavy interaction-only components — split into separate chunks so the
// profile page's initial JS is small on mobile. Loaded on first use (edit
// mode) instead of on every visit.
const GomoRichEditor = lazy(() => import("@/components/GomoRichEditor").then((m) => ({ default: m.GomoRichEditor })));
const AvatarCropper = lazy(() => import("@/components/AvatarCropper").then((m) => ({ default: m.AvatarCropper })));

export interface ProfileEditPanelProps {
  isOwnProfile: boolean;
  profile: Profile | null;
  bio: string;
  bioJson: unknown;
  bioEditorResetKey: number;
  cropImage: string | null;
  onBioChange: (json: unknown, text: string) => void;
  onCropCancel: () => void;
  onCropComplete: (croppedImage?: Blob) => void;
}

/** Edit-mode section: bio editor and the avatar crop dialog. The auto-theme
 *  switch and the Studio shortcut moved out — the studio now lives in the
 *  header actions, and the profile always renders the single standard banner. */
export function ProfileEditPanel({
  isOwnProfile,
  profile,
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
      <div>
        <Label>{t("profile.about")}</Label>
        <Suspense fallback={null}>
          <GomoRichEditor
            resetKey={bioEditorResetKey}
            contentJson={bioJson}
            legacyContent={bio}
            onChange={({ json, text }) => {
              onBioChange(json, text);
            }}
            placeholder={t("profile.aboutPlaceholder")}
            minHeightClassName="min-h-[120px]"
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