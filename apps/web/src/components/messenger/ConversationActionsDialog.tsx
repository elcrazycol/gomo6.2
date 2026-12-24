import { Eraser, Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import type { ConversationView } from "./types";

interface Props {
  open: boolean;
  conversation: ConversationView | null;
  busy: "delete" | "clear" | null;
  onClose: () => void;
  onDelete: () => void;
  onClear: () => void;
}

/**
 * Long-press (or right-click) action sheet for a chat-list row:
 * «Очистить историю» keeps the chat but removes its messages, «Удалить чат»
 * removes the conversation for every participant.
 */
export function ConversationActionsDialog({
  open,
  conversation,
  busy,
  onClose,
  onDelete,
  onClear,
}: Props) {
  const title = conversation
    ? conversation.is_notes
      ? "Заметки"
      : conversation.is_group
        ? conversation.group_name || "Группа"
        : conversation.other_display_name || conversation.other_username || "Чат"
    : "Чат";

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
      <DialogContent
        className="conversation-actions-dialog max-w-sm"
        aria-describedby={undefined}
      >
        <DialogTitle className="conversation-actions-title">{title}</DialogTitle>
        <div className="conversation-actions-list">
          <button
            type="button"
            className="conversation-action"
            disabled={Boolean(busy)}
            onClick={onClear}
          >
            <span className="conversation-action-icon"><Eraser size={18} /></span>
            <span>{busy === "clear" ? "Очищаем…" : "Очистить историю"}</span>
          </button>
          <button
            type="button"
            className="conversation-action is-danger"
            disabled={Boolean(busy)}
            onClick={onDelete}
          >
            <span className="conversation-action-icon"><Trash2 size={18} /></span>
            <span>{busy === "delete" ? "Удаляем…" : "Удалить чат"}</span>
          </button>
        </div>
        <button
          type="button"
          className="conversation-actions-cancel"
          disabled={Boolean(busy)}
          onClick={onClose}
        >
          Отмена
        </button>
      </DialogContent>
    </Dialog>
  );
}
