import { cn } from "@/lib/utils";
import { Gomo6Mark } from "@/components/Gomo6Mark";

export interface ProfileQrCardProps {
  /** Data URL of the rendered code (null while it is being generated). */
  src: string | null;
  /** Nickname printed under the code. */
  label: string;
  /** Card colour and the quiet zone around the modules. */
  background: string;
  /** Module/label colour (deep tint of `background`). */
  ink: string;
  className?: string;
}

/**
 * The card itself — a Telegram-style tile: the code on the chosen colour, the
 * brand mark in the middle and the nickname underneath. Purely presentational;
 * the dialog owns generation, colour state and export.
 */
export function ProfileQrCard({ src, label, background, ink, className }: ProfileQrCardProps) {
  return (
    <div
      data-testid="profile-qr-card"
      className={cn(
        "w-full rounded-[30px] p-[18px] shadow-[0_28px_70px_-24px_rgba(0,0,0,0.6)] ring-1 ring-black/5",
        className,
      )}
      style={{ backgroundColor: background }}
    >
      <div className="relative aspect-square overflow-hidden rounded-[20px]" style={{ backgroundColor: background }}>
        {src ? (
          <img
            src={src}
            alt={label}
            draggable={false}
            className="h-full w-full select-none object-contain"
          />
        ) : (
          <div
            className="h-full w-full animate-pulse rounded-[20px]"
            style={{ backgroundColor: `${ink}12` }}
            aria-hidden="true"
          />
        )}
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <span
            className="grid place-items-center rounded-[16px]"
            style={{ backgroundColor: background, color: ink, width: "23%", height: "23%" }}
            aria-hidden="true"
          >
            <Gomo6Mark className="h-[62%] w-[62%]" />
          </span>
        </div>
      </div>
      <div
        className="mt-2.5 truncate px-1 text-center text-[19px] font-extrabold uppercase leading-tight tracking-[0.14em]"
        style={{ color: ink }}
      >
        {label}
      </div>
    </div>
  );
}
