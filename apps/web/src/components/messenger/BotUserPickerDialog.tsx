import { useCallback, useEffect, useRef, useState } from "react";
import { Search } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { apiClient } from "@/integrations/api/client";
import { storageUrl } from "@/utils/storage";
import { getInitials } from "./utils";

export interface PickedBotUser {
  id: string;
  username: string;
  display_name?: string | null;
  avatar_url?: string | null;
}

interface Props {
  open: boolean;
  onClose: () => void;
  onPick: (user: PickedBotUser) => void;
}

/** Telegram-style user picker for a bot reply-keyboard `request_user` button. */
export function BotUserPickerDialog({ open, onClose, onPick }: Props) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PickedBotUser[]>([]);
  const [searching, setSearching] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setResults([]);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    if (!q) {
      setResults([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      apiClient
        .request<PickedBotUser[]>(`/api/v1/drops/users/search?q=${encodeURIComponent(q)}`)
        .then((res) => {
          if (!cancelled) setResults((res.data ?? []) as PickedBotUser[]);
        })
        .catch(() => {
          if (!cancelled) setResults([]);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query]);

  const choose = useCallback((user: PickedBotUser) => {
    onPick(user);
    onClose();
  }, [onPick, onClose]);

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="!w-[calc(100%-28px)] !max-w-[380px] rounded-2xl p-4">
        <DialogTitle className="text-base font-semibold">Выбрать пользователя</DialogTitle>
        <div className="bot-user-picker">
          <div className="relative">
            <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 opacity-55" aria-hidden="true" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Ник или имя…"
              className="bot-user-picker-input !pl-8"
              maxLength={64}
            />
          </div>
          <div className="bot-user-picker-list">
            {searching && <div className="composer-inline-state">Ищем…</div>}
            {!searching && query.trim() && results.length === 0 && (
              <div className="composer-inline-state">Никого не нашли</div>
            )}
            {!query.trim() && (
              <div className="composer-inline-state">Начни вводить ник, чтобы найти пользователя</div>
            )}
            {results.map((user) => {
              const src = user.avatar_url ? storageUrl("post-images", user.avatar_url) || user.avatar_url : null;
              return (
                <button key={user.id} type="button" className="bot-user-picker-item" onClick={() => choose(user)}>
                  <span className="avatar h-8 w-8 overflow-hidden rounded-full">
                    {src ? (
                      <img src={src} alt="" className="h-full w-full object-cover" />
                    ) : (
                      <span className="flex h-full w-full items-center justify-center text-xs">{getInitials(user.username)}</span>
                    )}
                  </span>
                  <span className="bot-user-picker-copy">
                    <span className="bot-user-picker-name">{user.display_name || user.username}</span>
                    <span className="bot-user-picker-username">@{user.username}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
