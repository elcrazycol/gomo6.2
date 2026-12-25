import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Eraser, Pin, PinOff, Trash2 } from "lucide-react";
import type { ConversationView } from "./types";

export interface ConversationActionPoint {
  x: number;
  y: number;
}

interface Props {
  conversation: ConversationView | null;
  anchor: ConversationActionPoint | null;
  busy: "delete" | "clear" | "pin" | null;
  onClose: () => void;
  onPin: () => void;
  onDelete: () => void;
  onClear: () => void;
}

const VIEWPORT_MARGIN = 8;
const FALLBACK_WIDTH = 224;
const FALLBACK_HEIGHT = 128;

/**
 * Right-click / long-press context menu for a chat-list row.
 *
 * Anchored at the click point (Telegram-style), clamped to the viewport with
 * flipping near the right/bottom edges, and animated from the corner where the
 * pointer landed. No modal backdrop: the rest of the list stays interactive so
 * clicking anywhere else simply dismisses the menu.
 */
export function ConversationActionsMenu({
  conversation,
  anchor,
  busy,
  onClose,
  onPin,
  onDelete,
  onClear,
}: Props) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const suppressClickRef = useRef(0);
  const open = Boolean(conversation && anchor);

  const place = useCallback(() => {
    const el = menuRef.current;
    if (!el || !anchor) return;
    const rect = el.getBoundingClientRect();
    const width = rect.width || FALLBACK_WIDTH;
    const height = rect.height || FALLBACK_HEIGHT;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const flipX = anchor.x + width > vw - VIEWPORT_MARGIN;
    const flipY = anchor.y + height > vh - VIEWPORT_MARGIN;
    const left = flipX
      ? Math.max(VIEWPORT_MARGIN, anchor.x - width)
      : Math.min(anchor.x, Math.max(VIEWPORT_MARGIN, vw - width - VIEWPORT_MARGIN));
    const top = flipY
      ? Math.max(VIEWPORT_MARGIN, anchor.y - height)
      : Math.min(anchor.y, Math.max(VIEWPORT_MARGIN, vh - height - VIEWPORT_MARGIN));

    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
    el.style.transformOrigin = `${flipY ? "bottom" : "top"} ${flipX ? "right" : "left"}`;
  }, [anchor]);

  useLayoutEffect(() => {
    if (!open) return;
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, place, conversation?.id, busy]);

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      // Dismiss on the next outside press. The click that follows must not
      // activate the row (or a button) under the menu.
      suppressClickRef.current = performance.now() + 400;
      onClose();
    };
    const onClickCapture = (event: MouseEvent) => {
      if (performance.now() >= suppressClickRef.current) return;
      suppressClickRef.current = 0;
      event.preventDefault();
      event.stopPropagation();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    const onScroll = () => onClose();
    const onResize = () => onClose();

    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("click", onClickCapture, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("click", onClickCapture, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open, onClose]);

  if (!open || !anchor || !conversation) return null;

  return createPortal(
    <div
      key={conversation.id}
      ref={menuRef}
      className="conversation-context-menu"
      role="menu"
      aria-label="Действия с чатом"
      style={{ left: anchor.x, top: anchor.y }}
      tabIndex={-1}
    >
      <button
        type="button"
        role="menuitem"
        className="conversation-menu-item"
        disabled={Boolean(busy)}
        onClick={onPin}
      >
        <span className="conversation-menu-icon">
          {conversation.is_pinned ? <PinOff size={18} /> : <Pin size={18} />}
        </span>
        <span>
          {busy === "pin"
            ? "Сохраняем…"
            : conversation.is_pinned
              ? "Открепить"
              : "Закрепить"}
        </span>
      </button>
      <div className="conversation-menu-divider" role="separator" />
      <button
        type="button"
        role="menuitem"
        className="conversation-menu-item"
        disabled={Boolean(busy)}
        onClick={onClear}
      >
        <span className="conversation-menu-icon"><Eraser size={18} /></span>
        <span>{busy === "clear" ? "Очищаем…" : "Очистить историю"}</span>
      </button>
      <div className="conversation-menu-divider" role="separator" />
      <button
        type="button"
        role="menuitem"
        className="conversation-menu-item is-danger"
        disabled={Boolean(busy)}
        onClick={onDelete}
      >
        <span className="conversation-menu-icon"><Trash2 size={18} /></span>
        <span>{busy === "delete" ? "Удаляем…" : "Удалить чат"}</span>
      </button>
    </div>,
    document.body,
  );
}
