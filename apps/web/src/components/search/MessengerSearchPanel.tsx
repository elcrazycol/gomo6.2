import { useMemo } from "react";
import { Loader2, Search, StickyNote } from "lucide-react";
import { UserAvatar } from "@/components/UserAvatar";
import { SearchSectionBar } from "@/components/search/SearchResultRow";
import { useMessengerStore } from "@/stores/messengerStore";
import { getGroupInitials } from "@/components/messenger/utils";
import type { ConversationView } from "@/components/messenger/types";
import type { SearchUser } from "@/utils/globalSearch";

export interface MessengerSearchPanelProps {
  query: string;
  users: SearchUser[];
  loading: boolean;
  onOpenConversation: (conversationId: string) => void;
  onOpenUser: (user: SearchUser) => void;
  onOpenNotes: () => void;
  onShowGlobalSearch: () => void;
  className?: string;
}

const NOTES_ALIASES = ["заметки", "заметка", "заметок", "notes", "note"];

export function normalizeMessengerQuery(query: string): string {
  return query.trim().toLowerCase().replace(/^@+/, "");
}

/** True for «замет…» / «notes» — the quick alias that opens the notes chat. */
export function isMessengerNotesQuery(query: string): boolean {
  const q = normalizeMessengerQuery(query);
  if (!q) return false;
  return NOTES_ALIASES.some((alias) => alias.startsWith(q) || q === alias);
}

function conversationScore(conversation: ConversationView, q: string): number {
  const fields = [
    conversation.other_username,
    conversation.other_display_name,
    conversation.group_name,
  ]
    .filter((value): value is string => Boolean(value))
    .map((value) => value.toLowerCase().replace(/^@+/, ""));
  if (fields.some((field) => field === q)) return 0;
  if (fields.some((field) => field.startsWith(q))) return 1;
  if (fields.some((field) => field.includes(q))) return 2;
  return -1;
}

function lastMessageTime(conversation: ConversationView): number {
  const parsed = conversation.last_message_at ? Date.parse(conversation.last_message_at) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Messenger chats matching a typed name / @username, best match first. */
export function findMessengerConversations(
  conversations: ConversationView[],
  query: string,
): ConversationView[] {
  const q = normalizeMessengerQuery(query);
  if (!q) return [];
  return conversations
    .filter((conversation) => !conversation.is_notes)
    .map((conversation) => ({ conversation, score: conversationScore(conversation, q) }))
    .filter((entry) => entry.score >= 0)
    .sort(
      (a, b) =>
        a.score - b.score ||
        lastMessageTime(b.conversation) - lastMessageTime(a.conversation),
    )
    .map((entry) => entry.conversation);
}

function RowButton({
  title,
  subtitle,
  avatar,
  onClick,
  testId,
}: {
  title: string;
  subtitle?: string;
  avatar: React.ReactNode;
  onClick: () => void;
  testId?: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      className="flex w-full items-center gap-3.5 px-4 py-2.5 text-left transition-colors hover:bg-muted/45 active:bg-muted/65 focus-visible:bg-primary/10 focus-visible:outline-none"
    >
      {avatar}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-semibold leading-tight text-foreground">
          {title}
        </span>
        {subtitle ? (
          <span className="mt-0.5 block truncate text-[13px] leading-snug text-muted-foreground">
            {subtitle}
          </span>
        ) : null}
      </span>
    </button>
  );
}

function ConversationAvatar({ conversation }: { conversation: ConversationView }) {
  if (conversation.is_group) {
    return (
      <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary/15 text-sm font-semibold text-primary ring-1 ring-inset ring-primary/25">
        {getGroupInitials(conversation.group_name)}
      </span>
    );
  }
  return (
    <UserAvatar
      src={conversation.other_avatar_url}
      userId={conversation.other_user_id}
      alt={conversation.other_username || ""}
      className="h-11 w-11 shrink-0 text-sm"
    />
  );
}

/**
 * Header-search results while the messenger page is open. It is messenger-first:
 * the same search box opens notes/chats and creates a 1:1 chat on Enter or tap —
 * never a profile page. Everywhere else the global search panel stays in charge.
 */
export function MessengerSearchPanel({
  query,
  users,
  loading,
  onOpenConversation,
  onOpenUser,
  onOpenNotes,
  onShowGlobalSearch,
  className = "",
}: MessengerSearchPanelProps) {
  const conversations = useMessengerStore((s) => s.conversations);
  const q = normalizeMessengerQuery(query);
  const hasQuery = Boolean(q);
  const notesMatch = isMessengerNotesQuery(query);

  const recentConversations = useMemo(
    () =>
      [...conversations]
        .filter((conversation) => !conversation.is_notes)
        .sort((a, b) => lastMessageTime(b) - lastMessageTime(a))
        .slice(0, 8),
    [conversations],
  );
  const matchingConversations = useMemo(
    () => findMessengerConversations(conversations, query),
    [conversations, query],
  );

  const existingUserIds = useMemo(
    () =>
      new Set(
        conversations
          .filter((conversation) => !conversation.is_group && !conversation.is_notes && conversation.other_user_id)
          .map((conversation) => conversation.other_user_id),
      ),
    [conversations],
  );
  const visibleUsers = useMemo(
    () => (hasQuery ? users.filter((user) => !existingUserIds.has(user.id)).slice(0, 8) : []),
    [users, hasQuery, existingUserIds],
  );

  const hasAnyResult = notesMatch || matchingConversations.length > 0 || visibleUsers.length > 0;

  const renderConversation = (conversation: ConversationView) => (
    <RowButton
      key={conversation.id}
      testId={`messenger-search-conversation-${conversation.id}`}
      title={
        conversation.is_group
          ? conversation.group_name || "Группа"
          : conversation.other_display_name || conversation.other_username || "Диалог"
      }
      subtitle={
        conversation.is_group
          ? conversation.last_message_preview || "Группа"
          : conversation.other_username
            ? `@${conversation.other_username}`
            : conversation.last_message_preview || "Диалог"
      }
      avatar={<ConversationAvatar conversation={conversation} />}
      onClick={() => onOpenConversation(conversation.id)}
    />
  );

  return (
    <div className={`flex flex-col overflow-hidden bg-background sm:bg-card text-foreground ${className}`}>
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
        {!hasQuery ? (
          <div>
            {recentConversations.length > 0 ? (
              <>
                <SearchSectionBar title="Недавние чаты" />
                <div className="divide-y divide-border/35">
                  {recentConversations.map(renderConversation)}
                </div>
              </>
            ) : (
              <div className="flex flex-col items-center justify-center px-6 py-10 text-center">
                <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-muted/70 text-muted-foreground">
                  <Search className="h-5 w-5" />
                </div>
                <p className="text-sm font-medium text-foreground/90">Поиск по мессенджеру</p>
                <p className="mt-1 max-w-xs text-xs text-muted-foreground">
                  Напиши имя, @никнейм или «заметки» — откроем чат сразу
                </p>
              </div>
            )}
          </div>
        ) : (
          <div>
            {notesMatch && (
              <div>
                <SearchSectionBar title="Заметки" />
                <div className="divide-y divide-border/35">
                  <RowButton
                    testId="messenger-search-notes"
                    title="Заметки"
                    subtitle="Только для тебя · E2E"
                    avatar={
                      <span className="inline-flex h-11 w-11 shrink-0 overflow-hidden rounded-full">
                        <span className="notes-avatar">
                          <StickyNote className="h-5 w-5" strokeWidth={2.1} />
                        </span>
                      </span>
                    }
                    onClick={onOpenNotes}
                  />
                </div>
              </div>
            )}

            {matchingConversations.length > 0 && (
              <div>
                <SearchSectionBar title="Чаты" />
                <div className="divide-y divide-border/35">
                  {matchingConversations.map(renderConversation)}
                </div>
              </div>
            )}

            {visibleUsers.length > 0 && (
              <div>
                <SearchSectionBar title="Пользователи" />
                <div className="divide-y divide-border/35">
                  {visibleUsers.map((user) => (
                    <RowButton
                      key={user.id}
                      testId={`messenger-search-user-${user.id}`}
                      title={user.display_name || `@${user.username}`}
                      subtitle={`@${user.username}`}
                      avatar={
                        <UserAvatar
                          src={user.avatar_url}
                          userId={user.id}
                          alt={user.username}
                          className="h-11 w-11 shrink-0 text-sm"
                        />
                      }
                      onClick={() => onOpenUser(user)}
                    />
                  ))}
                </div>
              </div>
            )}

            {loading && !hasAnyResult && (
              <div className="flex items-center justify-center gap-2 px-4 py-8 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
                <span>Ищем…</span>
              </div>
            )}

            {!loading && !hasAnyResult && (
              <div className="px-4 py-8 text-center text-sm text-muted-foreground">
                Ничего не найдено в мессенджере
              </div>
            )}
          </div>
        )}
      </div>

      {hasQuery && query.trim().length >= 2 && (
        <div className="border-t border-border/35 bg-card/40 p-3">
          <button
            type="button"
            data-testid="messenger-search-global"
            onClick={onShowGlobalSearch}
            className="w-full rounded-full bg-muted/70 px-4 py-2 text-center text-[13px] font-semibold text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Искать «{query.trim()}» по gomo6
          </button>
        </div>
      )}
    </div>
  );
}
