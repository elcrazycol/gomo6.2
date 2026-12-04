import { createPortal } from "react-dom";
import { AnimatePresence } from "motion/react";
import { ProfileQrPage } from "./ProfileQrPage";
import type { QrDesign, QrProfileLike } from "./qr";

export interface ProfileQrDialogProps {
  open: boolean;
  onClose: () => void;
  profile: QrProfileLike;
  /** The owner's saved skin (profile_customization.qr_color / qr_emoji_id). */
  design: QrDesign;
  /** Owner-only: may re-skin the card. */
  canEdit: boolean;
  onDesignChange: (next: QrDesign) => void;
}

/**
 * Portal shell for the QR page. The page itself mounts only while open (and is
 * kept a moment longer for its exit animation), so the emoji catalogue is never
 * touched on a profile visit and the state always starts from the owner's
 * saved design. A portal is required because profiles render inside animated,
 * transformed containers that would otherwise clip a fixed overlay.
 */
export function ProfileQrDialog({ open, onClose, profile, design, canEdit, onDesignChange }: ProfileQrDialogProps) {
  return createPortal(
    <AnimatePresence>
      {open && (
        <ProfileQrPage
          key="profile-qr"
          profile={profile}
          design={design}
          canEdit={canEdit}
          onDesignChange={onDesignChange}
          onClose={onClose}
        />
      )}
    </AnimatePresence>,
    document.body,
  );
}
