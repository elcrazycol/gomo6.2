import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Forward, Search } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { UserAvatar } from "@/components/UserAvatar";
import { useMessengerStore } from "@/stores/messengerStore";
import { storageUrl } from "@/utils/storage";
import { getGroupInitials, getInitials } from "./utils";
import type { ConversationView } from "./types";

interface Props {
  open: boolean;
  onClose: () => void;
  onSend: (targetConversationIds: string[]) => Promise<void>;
}

function targetName(conversation: ConversationView): string {
  if (conversation.is_group) return conversation.group_name || "Группа";
  return conversation.other_display_name || conversation.other_username || "Диалог";
}

function targetSubtitle(conversation: ConversationView): string {
  if (conversation.is_group) {
    const count = conversation.member_count ?? 0;
    return `${count} участник${count === 1 ? "" : count < 5 ? "а" : "ов"}`;
  }
  return conversation.other_username ? `@${conversation.other_username}` : "";
}

/**
 * Telegram-style forward picker: the list of chats, multi-select with check
 * circles, one "Переслать" action. The reader can forward the same message(s)
 * to several chats at once.
 */
export function ForwardPickerDialog({ open, onClose, onSend }: Props) {
  const conversations = useMessengerStore((s) => s.conversations);
  const [query, setQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [sending, setSending] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const eligible = useMemo(
    () =>
      conversations.filter(
        (conversation) =>
          !conversation.is_notes && conversation.encryption_mode !== "e2e",
      ),
    [conversations],
  );

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return eligible;
    return eligible.filter((conversation) => {
      const name = targetName(conversation).toLowerCase();
      const username = (conversation.other_username || "").toLowerCase();
      const groupName = (conversation.group_name || "").toLowerCase();
      return name.includes(q) || username.includes(q) || groupName.includes(q);
    });
  }, [eligible, query]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelectedIds(new Set());
    setSending(false);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => window.clearTimeout(timer);
  }, [open]);

  const toggle = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleSend = useCallback(async () => {
    if (sending || selectedIds.size === 0) return;
    setSending(true);
    try {
      await onSend([...selectedIds]);
    } catch {
      // Parent surfaces the error toast; keep the dialog open for a retry.
    } finally {
      setSending(false);
    }
  }, [onSend, selectedIds, sending]);

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !sending) onClose(); }}>
      <DialogContent className="new-chat-dialog forward-dialog gap-0 overflow-hidden p-0">
        <div className="new-chat-head">
          <DialogTitle className="new-chat-title">
            Переслать{selectedIds.size > 0 ? ` · ${selectedIds.size}` : ""}
          </DialogTitle>
        </div>

        <div className="new-chat-search">
          <Search size={16} className="new-chat-search-icon" aria-hidden="true" />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Кому переслать?"
            className="new-chat-search-input"
            aria-label="Кому переслать"
          />
        </div>

        <div className="new-chat-body forward-list">
          {visible.length === 0 ? (
            <p className="new-chat-empty">
              {query.trim() ? "Никого не нашли" : "Нет чатов, куда можно переслать"}
            </p>
          ) : (
            visible.map((conversation) => {
              const selected = selectedIds.has(conversation.id);
              return (
                <button
                  key={conversation.id}
                  type="button"
                  className={`new-chat-row forward-row${selected ? " is-selected" : ""}`}
                  aria-pressed={selected}
                  disabled={sending}
                  onClick={() => toggle(conversation.id)}
                >
                  <span className="avatar">
                    {conversation.is_group ? (
                      conversation.group_avatar_url ? (
                        <img
                          src={storageUrl("post-images", conversation.group_avatar_url) || undefined}
                          alt=""
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <span>{getGroupInitials(conversation.group_name)}</span>
                      )
                    ) : conversation.other_avatar_url ? (
                      <UserAvatar
                        src={conversation.other_avatar_url}
                        userId={conversation.other_user_id ?? ""}
                        alt={conversation.other_username || ""}
                        className="h-full w-full"
                      />
                    ) : (
                      <span>{getInitials(conversation.other_username || "")}</span>
                    )}
                  </span>
                  <span className="new-chat-row-copy">
                    <span className="new-chat-row-name">{targetName(conversation)}</span>
                    <span className="new-chat-row-sub">{targetSubtitle(conversation)}</span>
                  </span>
                  <span className={`forward-check${selected ? " is-selected" : ""}`} aria-hidden="true">
                    {selected && <Check size={14} strokeWidth={3} />}
                  </span>
                </button>
              );
            })
          )}
        </div>

        <div className="forward-footer">
          <button
            type="button"
            className="forward-send-btn"
            disabled={selectedIds.size === 0 || sending}
            onClick={() => void handleSend()}
          >
            <Forward size={16} />
            <span>{sending ? "Пересылаем…" : selectedIds.size > 0 ? `Переслать (${selectedIds.size})` : "Переслать"}</span>
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
