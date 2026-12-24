import { ArrowRight, Loader2, Rocket, Send } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import type { PublishButtonStyle } from "@/lib/publishButtonStyle";

interface PublishButtonProps {
  style: PublishButtonStyle;
  creating?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  /** Overrides the default «Опубликовать» label (e.g. «Сохранить» in edit mode). */
  label?: string;
  /** Render only the visuals as a non-interactive <span> (settings previews/selects). */
  preview?: boolean;
}

/**
 * The g-sub composer publish button. The visual style is user-selectable in
 * Settings → Appearance → «Кнопка публикации».
 */
export const PublishButton = ({ style, creating = false, disabled = false, onClick, label = "Опубликовать", preview = false }: PublishButtonProps) => {
  const spinner = <Loader2 className="h-4 w-4 animate-spin" />;
  const wrap = (className: string, children: ReactNode, opts?: { title?: string; style?: CSSProperties }) => {
    if (preview) {
      return (
        <span aria-hidden="true" className={className} style={opts?.style}>
          {children}
        </span>
      );
    }
    return (
      <button
        type="button"
        onClick={onClick ?? (() => {})}
        disabled={disabled || creating}
        title={opts?.title}
        aria-label={opts?.title}
        className={className}
        style={opts?.style}
      >
        {children}
      </button>
    );
  };

  if (style === "text-link") {
    return wrap(
      "group inline-flex h-9 items-center gap-1 rounded-md px-1 text-sm font-semibold text-primary transition-colors hover:text-primary/80 active:scale-95 disabled:pointer-events-none disabled:opacity-50",
      creating ? (
        spinner
      ) : (
        <>
          {label}
          <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
        </>
      ),
    );
  }

  if (style === "send-circle") {
    return wrap(
      "group inline-flex h-9 items-center rounded-full bg-gradient-to-r from-primary to-accent px-2.5 text-primary-foreground shadow-[0_4px_16px_oklch(var(--primary)/0.35)] transition-all hover:brightness-110 hover:shadow-[0_4px_22px_oklch(var(--primary)/0.5)] active:scale-95 disabled:pointer-events-none disabled:opacity-50",
      <>
        {creating ? spinner : <Send className="h-4 w-4 shrink-0" />}
        <span className="max-w-0 overflow-hidden whitespace-nowrap text-sm font-semibold opacity-0 transition-all duration-200 group-hover:ml-1.5 group-hover:max-w-[140px] group-hover:opacity-100">
          {label}
        </span>
      </>,
      { title: label },
    );
  }

  if (style === "neon-pill") {
    return wrap(
      "inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-sm font-semibold text-primary transition-all hover:shadow-[0_0_18px_oklch(var(--primary)/0.4)] active:scale-95 disabled:pointer-events-none disabled:opacity-50",
      <>{creating ? spinner : <Send className="h-4 w-4 -ml-0.5" />}{label}</>,
      {
        style: {
          border: "1.5px solid transparent",
          background:
            "linear-gradient(oklch(var(--card)), oklch(var(--card))) padding-box, linear-gradient(120deg, oklch(var(--primary)), oklch(var(--accent))) border-box",
        },
      },
    );
  }

  if (style === "icon-pill") {
    return wrap(
      "inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground transition-all hover:bg-primary/90 active:scale-95 disabled:pointer-events-none disabled:opacity-50",
      <>{creating ? spinner : <Rocket className="h-4 w-4 -ml-0.5" />}{label}</>,
    );
  }

  // gradient-pill (default)
  return wrap(
    "inline-flex h-9 items-center gap-1.5 rounded-full bg-gradient-to-r from-primary to-accent px-4 text-sm font-semibold text-primary-foreground shadow-[0_4px_16px_oklch(var(--primary)/0.35)] transition-all hover:brightness-110 hover:shadow-[0_4px_22px_oklch(var(--primary)/0.5)] active:scale-95 disabled:pointer-events-none disabled:opacity-50",
    <>{creating ? spinner : <Send className="h-4 w-4 -ml-0.5" />}{label}</>,
  );
};
