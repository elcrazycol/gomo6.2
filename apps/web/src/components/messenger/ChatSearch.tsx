import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Search, X } from "lucide-react";
import type { ConversationView, MessageView } from "./types";
import { searchConversationMessages } from "@/services/messengerSearch";
import { messengerPlainPreview } from "./messengerRichTextUtils";
import { formatTime } from "./utils";

export interface ChatTagCount {
  emoji: string;
  count: number;
}

export interface ChatSearchController {
  query: string;
  setQuery: (value: string) => void;
  results: MessageView[];
  loading: boolean;
  submitted: boolean;
  error: string | null;
  /** Reaction-tag chips for the notes chat (empty for every other chat). */
  tags: ChatTagCount[];
  activeTag: string | null;
  selectTag: (emoji: string) => void;
  submit: () => Promise<void>;
  jumpTo: (messageId: string) => void;
  reset: () => void;
}

interface SearchControllerProps {
  conversation: ConversationView | null;
  messages: MessageView[];
  onJump: (messageId: string) => void;
}

/**
 * State of the in-chat search. The request runs only when the reader submits
 * (button / Enter), not on every keystroke, so typing is free and the server
 * sees one bounded query per search. E2E/notes search runs locally over the
 * device-decrypted copy (see `searchConversationMessages`).
 */
export function useChatSearch({ conversation, messages, onJump }: SearchControllerProps): ChatSearchController {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<MessageView[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const generationRef = useRef(0);
  const conversationId = conversation?.id ?? null;

  const reset = useCallback(() => {
    generationRef.current += 1;
    setQuery("");
    setResults([]);
    setLoading(false);
    setSubmitted(false);
    setError(null);
    setActiveTag(null);
  }, []);

  useEffect(() => {
    reset();
  }, [conversationId, reset]);

  // Emoji reaction tags of the notes chat (= tags), with counts.
  const tags = useMemo<ChatTagCount[]>(() => {
    if (!conversation?.is_notes) return [];
    const counts = new Map<string, number>();
    for (const message of messages) {
      if (message.is_deleted || message.deleting) continue;
      const ownTags = message.notesReactions
        ?? (message.reactions ?? []).map((chip) => chip.emoji);
      const seen = new Set<string>();
      for (const emoji of ownTags) {
        if (!emoji || seen.has(emoji)) continue;
        seen.add(emoji);
        counts.set(emoji, (counts.get(emoji) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .map(([emoji, count]) => ({ emoji, count }))
      .sort((a, b) => b.count - a.count || a.emoji.localeCompare(b.emoji));
  }, [conversation?.is_notes, messages]);

  const runSearch = useCallback(async (term: string, tag: string | null) => {
    if ((!term && !tag) || !conversation) return;
    const generation = ++generationRef.current;
    setLoading(true);
    setSubmitted(true);
    setError(null);
    try {
      const found = await searchConversationMessages(conversation, messages, term, 50, tag);
      if (generation !== generationRef.current) return;
      setResults(found);
    } catch {
      if (generation !== generationRef.current) return;
      setResults([]);
      setError("Не удалось выполнить поиск");
    } finally {
      if (generation === generationRef.current) setLoading(false);
    }
  }, [conversation, messages]);

  const submit = useCallback(async () => {
    const term = query.trim();
    if (!term && !activeTag) return;
    await runSearch(term, activeTag);
  }, [activeTag, query, runSearch]);

  const selectTag = useCallback((emoji: string) => {
    const next = activeTag === emoji ? null : emoji;
    setActiveTag(next);
    const term = query.trim();
    if (!term && !next) {
      generationRef.current += 1;
      setResults([]);
      setLoading(false);
      setSubmitted(false);
      setError(null);
      return;
    }
    void runSearch(term, next);
  }, [activeTag, query, runSearch]);

  const jumpTo = useCallback((messageId: string) => {
    onJump(messageId);
  }, [onJump]);

  return useMemo(
    () => ({
      query,
      setQuery,
      results,
      loading,
      submitted,
      error,
      tags,
      activeTag,
      selectTag,
      submit,
      jumpTo,
      reset,
    }),
    [query, results, loading, submitted, error, tags, activeTag, selectTag, submit, jumpTo, reset],
  );
}

export function ChatSearchHeader({
  search,
  onClose,
  tags,
  activeTag,
  onSelectTag,
}: {
  search: ChatSearchController;
  onClose: () => void;
  /** Optional override (the controller already exposes notes tags). */
  tags?: ChatTagCount[];
  activeTag?: string | null;
  onSelectTag?: (emoji: string) => void;
}) {
  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void search.submit();
  };
  const visibleTags = tags ?? search.tags;
  const selectedTag = activeTag !== undefined ? activeTag : search.activeTag;
  const selectTag = onSelectTag ?? search.selectTag;

  return (
    <>
      <div className="chat-topbar chat-topbar--search">
        <div className="chat-topbar-main">
          <button
            type="button"
            className="chat-search-close"
            onClick={onClose}
            aria-label="Закрыть поиск"
          >
            <X size={16} />
          </button>
          <form className="chat-search-form" onSubmit={handleSubmit} role="search">
            <Search className="chat-search-icon" size={17} aria-hidden="true" />
            <input
              type="search"
              className="chat-search-input"
              value={search.query}
              onChange={(event) => search.setQuery(event.target.value)}
              placeholder="Поиск по чату"
              aria-label="Поиск по сообщениям"
              autoFocus
              maxLength={100}
              enterKeyHint="search"
            />
            <button
              type="submit"
              className="chat-search-submit"
              disabled={(!search.query.trim() && !selectedTag) || search.loading}
            >
              {search.loading ? "Ищем…" : "Найти"}
            </button>
          </form>
        </div>
      </div>
      {visibleTags.length > 0 && (
        <div className="chat-search-tags" role="tablist" aria-label="Теги заметок">
          {visibleTags.map(({ emoji, count }) => {
            const active = selectedTag === emoji;
            return (
              <button
                key={emoji}
                type="button"
                role="tab"
                aria-selected={active}
                aria-label={`${emoji} — ${count}`}
                className={`chat-search-tag${active ? " is-active" : ""}`}
                onClick={() => selectTag(emoji)}
              >
                <span className="chat-search-tag-emoji" aria-hidden="true">{emoji}</span>
                <span className="chat-search-tag-count">{count}</span>
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return <>{text}</>;
  const matcher = new RegExp(`(${tokens.map(escapeRegExp).join("|")})`, "gi");
  const parts = text.split(matcher);
  const tokenSet = new Set(tokens);
  return (
    <>
      {parts.map((part, index) =>
        tokenSet.has(part.toLowerCase())
          ? <mark key={index} className="chat-search-mark">{part}</mark>
          : <span key={index}>{part}</span>,
      )}
    </>
  );
}

function resultSender(message: MessageView, conversation: ConversationView, meId: string | null): string {
  if (message.sender_user_id === meId) return "Вы";
  if (conversation.is_group) return message.sender_username || "Участник";
  return conversation.other_display_name || conversation.other_username || "Собеседник";
}

function resultDate(message: MessageView): string {
  const date = new Date(message.sent_at);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  return sameDay
    ? formatTime(message.sent_at)
    : `${date.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" })} ${formatTime(message.sent_at)}`;
}

export function ChatSearchResults({
  search,
  conversation,
  meId,
}: {
  search: ChatSearchController;
  conversation: ConversationView;
  meId: string | null;
}) {
  // While the reader is typing the chat stays visible — the header itself is
  // the input. Results replace the message list only after «Найти» was pressed.
  if (!search.submitted) return null;
  return (
    <div className="chat-search-panel" role="region" aria-label="Результаты поиска">
      {search.loading ? (
        <div className="chat-search-state">Ищем…</div>
      ) : search.error ? (
        <div className="chat-search-state is-error">{search.error}</div>
      ) : search.results.length === 0 ? (
        <div className="chat-search-state">
          {search.activeTag ? "Нет заметок с этим тегом" : "Ничего не найдено"}
        </div>
      ) : (
        <ul className="chat-search-results">
          {search.results.map((message) => {
            const plain = messengerPlainPreview(message.content).trim();
            const text = plain || "Вложение";
            return (
              <li key={message.id}>
                <button
                  type="button"
                  className="chat-search-result"
                  onClick={() => search.jumpTo(message.id)}
                >
                  <span className="chat-search-result-head">
                    <span className="chat-search-result-sender">{resultSender(message, conversation, meId)}</span>
                    <span className="chat-search-result-time">{resultDate(message)}</span>
                  </span>
                  <span className="chat-search-result-text">
                    <HighlightedText text={text} query={search.query} />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="chat-search-count" aria-live="polite">
        {!search.loading && !search.error && search.results.length > 0
          ? `Найдено: ${search.results.length}`
          : ""}
      </div>
    </div>
  );
}
