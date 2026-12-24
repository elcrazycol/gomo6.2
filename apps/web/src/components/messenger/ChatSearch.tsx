import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Search, X } from "lucide-react";
import type { ConversationView, MessageView } from "./types";
import { searchConversationMessages } from "@/services/messengerSearch";
import { messengerPlainPreview } from "./messengerRichTextUtils";
import { formatTime } from "./utils";

export interface ChatSearchController {
  query: string;
  setQuery: (value: string) => void;
  results: MessageView[];
  loading: boolean;
  submitted: boolean;
  error: string | null;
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
  const generationRef = useRef(0);
  const conversationId = conversation?.id ?? null;

  const reset = useCallback(() => {
    generationRef.current += 1;
    setQuery("");
    setResults([]);
    setLoading(false);
    setSubmitted(false);
    setError(null);
  }, []);

  useEffect(() => {
    reset();
  }, [conversationId, reset]);

  const submit = useCallback(async () => {
    const term = query.trim();
    if (!term || !conversation) return;
    const generation = ++generationRef.current;
    setLoading(true);
    setSubmitted(true);
    setError(null);
    try {
      const found = await searchConversationMessages(conversation, messages, term, 50);
      if (generation !== generationRef.current) return;
      setResults(found);
    } catch {
      if (generation !== generationRef.current) return;
      setResults([]);
      setError("Не удалось выполнить поиск");
    } finally {
      if (generation === generationRef.current) setLoading(false);
    }
  }, [conversation, messages, query]);

  const jumpTo = useCallback((messageId: string) => {
    onJump(messageId);
  }, [onJump]);

  return useMemo(
    () => ({ query, setQuery, results, loading, submitted, error, submit, jumpTo, reset }),
    [query, results, loading, submitted, error, submit, jumpTo, reset],
  );
}

export function ChatSearchHeader({
  search,
  onClose,
}: {
  search: ChatSearchController;
  onClose: () => void;
}) {
  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void search.submit();
  };

  return (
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
            disabled={!search.query.trim() || search.loading}
          >
            {search.loading ? "Ищем…" : "Найти"}
          </button>
        </form>
      </div>
    </div>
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
        <div className="chat-search-state">Ничего не найдено</div>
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
