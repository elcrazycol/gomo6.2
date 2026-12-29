import { createPortal } from "react-dom";

interface Props {
  testId: string;
  src: string;
  /** Changing the key re-triggers the pop-in animation on tile switches. */
  previewKey: string;
}

/** Centred enlarged preview overlay shared by emoji and sticker pickers. */
export function EmojiPreviewOverlay({ testId, src, previewKey }: Props) {
  return createPortal(
    <div
      data-testid={testId}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-[170] flex items-center justify-center p-6 select-none"
    >
      <div className="emoji-preview-backdrop-in absolute inset-0 bg-black/45 backdrop-blur-md" />
      <img
        key={previewKey}
        src={src}
        alt=""
        draggable={false}
        className="emoji-preview-image-in relative h-[min(52vmin,280px)] w-[min(52vmin,280px)] select-none object-contain drop-shadow-2xl"
      />
    </div>,
    document.body,
  );
}
