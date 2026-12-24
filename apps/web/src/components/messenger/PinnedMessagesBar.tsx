import { useEffect, useMemo, useState } from "react";
import { Pin } from "lucide-react";
import type { MessageView } from "./types";
import { messengerPlainPreview } from "./messengerRichTextUtils";

interface Props {
  pins: MessageView[];
  onJump: (messageId: string) => void;
}

/**
 * Compact Telegram-style pinned bar for regular/group chats. With multiple
 * pins one tap jumps to the active one and steps to the next (the counter
 * shows where you are), so the bar stays a single row and never pushes the
 * message list down.
 */
export function PinnedMessagesBar({ pins, onJump }: Props) {
  const [activeIndex, setActiveIndex] = useState(0);
  const idsKey = useMemo(() => pins.map((pin) => pin.id).join(","), [pins]);

  useEffect(() => {
    setActiveIndex(0);
  }, [idsKey]);

  if (pins.length === 0) return null;
  const index = activeIndex < pins.length ? activeIndex : 0;
  const active = pins[index];
  const text = messengerPlainPreview(active.content).trim() || "Вложение";

  return (
    <button
      type="button"
      className="pinned-message-banner pinned-messages-banner"
      onClick={() => {
        onJump(active.id);
        if (pins.length > 1) setActiveIndex((index + 1) % pins.length);
      }}
      title={pins.length > 1 ? "Перейти к следующему закреплённому сообщению" : "Перейти к закреплённому сообщению"}
    >
      <div className="pinned-message-icon"><Pin size={12} /></div>
      <div className="pinned-message-content">
        <p className="pinned-message-text">{text}</p>
      </div>
      {pins.length > 1 && (
        <span className="pinned-messages-count" aria-label={`Закреплённое сообщение ${index + 1} из ${pins.length}`}>
          {index + 1}/{pins.length}
        </span>
      )}
    </button>
  );
}
