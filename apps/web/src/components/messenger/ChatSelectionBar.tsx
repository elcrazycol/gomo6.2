import { Copy, Forward, Trash2, X } from "lucide-react";

interface Props {
  count: number;
  canDelete: boolean;
  canForward: boolean;
  onClose: () => void;
  onCopy: () => void;
  onForward: () => void;
  onDelete: () => void;
}

/**
 * Telegram-style selection header: the chat topbar becomes a toolbar while
 * one or more messages are checked. It replaces the info capsule but keeps the
 * same height/position, so the list does not shift when entering/leaving
 * selection mode.
 */
export function ChatSelectionBar({ count, canDelete, canForward, onClose, onCopy, onForward, onDelete }: Props) {
  return (
    <div className="chat-selection-bar" role="toolbar" aria-label="Выбранные сообщения">
      <button
        type="button"
        className="chat-selection-btn"
        onClick={onClose}
        aria-label="Отменить выбор"
        title="Отменить выбор"
      >
        <X size={19} />
      </button>
      <span className="chat-selection-count" aria-live="polite">
        Выбрано {count}
      </span>
      <div className="chat-selection-actions">
        <button
          type="button"
          className="chat-selection-btn"
          onClick={onCopy}
          aria-label="Копировать выбранные сообщения"
          title="Копировать"
        >
          <Copy size={17} />
        </button>
        <button
          type="button"
          className="chat-selection-btn"
          onClick={onForward}
          disabled={!canForward}
          aria-label="Переслать выбранные сообщения"
          title={canForward ? "Переслать" : "Пересылка из зашифрованных чатов пока недоступна"}
        >
          <Forward size={17} />
        </button>
        <button
          type="button"
          className="chat-selection-btn is-danger"
          onClick={onDelete}
          disabled={!canDelete}
          aria-label="Удалить выбранные сообщения"
          title={canDelete ? "Удалить" : "Удалять можно только свои сообщения"}
        >
          <Trash2 size={17} />
        </button>
      </div>
    </div>
  );
}
