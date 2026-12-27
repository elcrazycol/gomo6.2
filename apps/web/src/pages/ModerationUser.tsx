import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { format } from "date-fns";
import { formatShortRelativeTime } from "@/utils/relativeTimeShort";
import { formatCompactNumber } from "@/utils/formatNumber";
import { useDateLocale } from "@/i18n/dateLocale";
import {
  AlertTriangle, Ban, Check, ExternalLink, Flag, Gavel, Loader2, StickyNote, Trash2, Undo2, UserCog,
} from "lucide-react";
import { toast } from "sonner";

import { apiClient } from "@/integrations/api/client";
import { useModeratorGate } from "@/hooks/useModeratorGate";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { REPORT_CATEGORIES } from "@/components/moderation/ReportDialog";
import { ModerationShell } from "@/components/moderation/ModerationShell";
import { SANCTION_LABELS } from "@/components/moderation/meta";
import { safeDate } from "@/utils/safeDate";
import { storageUrl } from "@/utils/storage";
import { cn } from "@/lib/utils";

// ── API shape (GET /api/v1/moderation/users/:id) ─────────────────────────────

interface CardUser {
  id: string;
  username: string;
  display_name?: string;
  bio?: string;
  flair?: string;
  avatar_url?: string;
  created_at?: string;
  is_online: boolean;
  aura: number;
  posts: number;
  threads: number;
  wall_posts: number;
  comments: number;
  likes_received: number;
  roles: string[];
  is_staff: boolean;
}

interface SanctionItem {
  id: string;
  kind: "warn" | "mute" | "ban";
  reason: string;
  reason_code?: string | null;
  issued_by?: string;
  created_at?: string;
  expires_at?: string | null;
  revoked_at?: string | null;
  revoked_by?: string;
  active: boolean;
}

interface NoteItem {
  id: string;
  body: string;
  author?: string;
  created_at?: string;
}

interface CardReport {
  id: string;
  target_type: string;
  target_id: string;
  target_link?: string;
  reporter: { username: string };
  category: string;
  reason: string;
  status: "open" | "resolved" | "rejected";
  created_at?: string;
}

interface ReportSummary {
  open: number;
  total: number;
  recent: CardReport[];
}

interface UserCard {
  user: CardUser;
  sanctions: SanctionItem[];
  notes: NoteItem[];
  reports_against: ReportSummary;
  reports_by: ReportSummary;
}

interface ActivityItem {
  id: number;
  event_type: string;
  target_type?: string;
  target_id?: string;
  link?: string;
  created_at?: string;
}

const SANCTION_STYLES: Record<string, string> = {
  warn: "border-amber-500/30 bg-amber-500/10 text-amber-600",
  mute: "border-orange-500/30 bg-orange-500/10 text-orange-600",
  ban: "border-destructive/40 bg-destructive/10 text-destructive",
};

const DURATIONS: { value: string; label: string }[] = [
  { value: "0", label: "Навсегда" },
  { value: "60", label: "1 час" },
  { value: "1440", label: "1 день" },
  { value: "10080", label: "7 дней" },
  { value: "43200", label: "30 дней" },
];

const EVENT_LABELS: Record<string, string> = {
  entry_created: "Создал запись",
  comment_created: "Написал комментарий",
  like_given: "Поставил лайк",
  like_received: "Получил лайк",
  repost_created: "Сделал репост",
  sub_joined: "Вступил в саб",
  rules_accepted: "Принял правила саба",
  sub_created: "Создал саб",
  gift_sent: "Отправил подарок",
  gift_received: "Получил подарок",
  avatar_updated: "Обновил аватар",
  bio_updated: "Обновил описание",
  profile_styled: "Оформил профиль",
  integration_connected: "Подключил интеграцию",
  daily_visit: "Был на сайте",
};

const categoryLabel = (value: string): string =>
  REPORT_CATEGORIES.find((c) => c.value === value)?.label ?? value;

const plural = (n: number, one: string, few: string, many: string): string =>
  n === 1 ? one : n < 5 ? few : many;

function Counter({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="rounded-lg border border-border/60 bg-surface px-3 py-2">
      <div className="text-lg font-bold leading-none">{value}</div>
      <div className="mt-1 text-[11px] text-muted-foreground">{label}</div>
    </div>
  );
}

function ReportRow({ report, dateLocale }: { report: CardReport; dateLocale: ReturnType<typeof useDateLocale> }) {
  return (
    <div className="rounded-lg border border-border/50 bg-background/60 p-2.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span className="font-medium">{report.reporter.username}</span>
        <span className="rounded-full border border-border/60 px-2 py-0.5 text-[11px] text-muted-foreground">
          {categoryLabel(report.category)}
        </span>
        <span className="text-xs text-muted-foreground">
          {report.created_at ? formatShortRelativeTime(safeDate(report.created_at)) : ""}
        </span>
        {report.status === "resolved" && <span className="text-[11px] text-green-600">оставлена</span>}
        {report.status === "rejected" && <span className="text-[11px] text-muted-foreground">отклонена</span>}
        {report.target_link && (
          <a
            href={report.target_link}
            target="_blank"
            rel="noreferrer"
            className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-primary"
          >
            <ExternalLink className="h-3 w-3" />
            {report.target_type}
          </a>
        )}
      </div>
      <p className="mt-1 whitespace-pre-wrap break-words text-sm text-muted-foreground">{report.reason}</p>
    </div>
  );
}

/**
 * Moderation user card — everything a moderator needs about one account in one
 * screen: the summary, sanction history + apply/revoke, internal notes, reports
 * filed against the user and by the user, and their action log from the
 * append-only activity ledger.
 */
const ModerationUser = () => {
  const { isModerator, isAdmin, canReadModeration } = useModeratorGate();
  const { userId } = useParams<{ userId: string }>();
  const dateLocale = useDateLocale();

  const [card, setCard] = useState<UserCard | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const [editUsername, setEditUsername] = useState("");
  const [editDisplayName, setEditDisplayName] = useState("");
  const [editBio, setEditBio] = useState("");
  const [editFlair, setEditFlair] = useState("");

  const [sanctionKind, setSanctionKind] = useState("warn");
  const [sanctionReason, setSanctionReason] = useState("");
  const [sanctionDuration, setSanctionDuration] = useState("0");
  const [revokeTarget, setRevokeTarget] = useState<SanctionItem | null>(null);

  const [noteBody, setNoteBody] = useState("");
  const [noteDeleteTarget, setNoteDeleteTarget] = useState<NoteItem | null>(null);

  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [activityCursor, setActivityCursor] = useState("");
  const [activityFilter, setActivityFilter] = useState("all");
  const [activityLoading, setActivityLoading] = useState(false);

  const loadCard = useCallback(async () => {
    if (!userId) return;
    setLoading(true);
    try {
      const { data, error } = await apiClient.rawRequest<UserCard>(`/api/v1/moderation/users/${userId}`);
      if (error) throw error;
      setCard((data as UserCard) ?? null);
    } catch (err) {
      console.error("Error loading user card:", err);
      toast.error("Не удалось загрузить карточку");
    } finally {
      setLoading(false);
    }
  }, [userId]);

  const loadActivity = useCallback(
    async (cursor: string, filter: string, append: boolean) => {
      if (!userId) return;
      setActivityLoading(true);
      try {
        const params = new URLSearchParams({ limit: "30" });
        if (filter !== "all") params.set("event_type", filter);
        if (cursor) params.set("before_id", cursor);
        const { data } = await apiClient.rawRequest<{ items: ActivityItem[]; next_cursor: string }>(
          `/api/v1/moderation/users/${userId}/activity?${params}`,
        );
        const payload = (data ?? { items: [], next_cursor: "" }) as { items: ActivityItem[]; next_cursor: string };
        const items = payload.items ?? [];
        setActivity((prev) => (append ? [...prev, ...items] : items));
        setActivityCursor(payload.next_cursor ?? "");
      } catch (err) {
        console.error("Error loading activity:", err);
      } finally {
        setActivityLoading(false);
      }
    },
    [userId],
  );

  useEffect(() => {
    if (!canReadModeration) return;
    loadCard();
  }, [canReadModeration, loadCard]);

  useEffect(() => {
    if (!canReadModeration) return;
    loadActivity("", activityFilter, false);
  }, [canReadModeration, activityFilter, loadActivity]);

  // Refresh the edit form when the card (re)loads or an edit is saved.
  useEffect(() => {
    if (!card) return;
    setEditUsername(card.user.username ?? "");
    setEditDisplayName(card.user.display_name ?? "");
    setEditBio(card.user.bio ?? "");
    setEditFlair(card.user.flair ?? "");
  }, [card?.user.id, card?.user.username, card?.user.display_name, card?.user.bio, card?.user.flair]);

  const patchUserProfile = async (patch: Record<string, string>) => {
    if (!userId || Object.keys(patch).length === 0) return;
    setBusy("profile");
    try {
      await apiClient.rawRequest(`/api/v1/moderation/users/${userId}/profile`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      toast.success("Данные профиля обновлены");
      await loadCard();
    } catch (err) {
      const e = err as { code?: string; message?: string };
      const message =
        e.code === "username_taken"
          ? "Этот юзернейм уже занят"
          : e.code === "username_length"
            ? "Юзернейм должен быть от 3 до 20 символов"
            : e.code === "username_chars"
              ? "Юзернейм может содержать только латинские буквы и цифры"
              : e.code === "flair_too_long"
                ? "Флейр слишком длинный"
                : e.message || "Не удалось обновить профиль";
      toast.error(message);
    } finally {
      setBusy(null);
    }
  };

  const saveProfileEdit = () => {
    if (!card) return;
    const patch: Record<string, string> = {};
    const username = editUsername.trim();
    const displayName = editDisplayName.trim();
    const bio = editBio.trim();
    const flair = editFlair.trim();
    if (username !== card.user.username) patch.username = username;
    if (displayName !== (card.user.display_name ?? "")) patch.display_name = displayName;
    if (bio !== (card.user.bio ?? "")) patch.bio = bio;
    if (flair !== (card.user.flair ?? "")) patch.flair = flair;
    if (Object.keys(patch).length === 0) {
      toast.error("Нет изменений");
      return;
    }
    void patchUserProfile(patch);
  };

  const applySanction = async () => {
    if (!userId) return;
    const reason = sanctionReason.trim();
    if (reason.length < 3) {
      toast.error("Опишите причину санкции");
      return;
    }
    setBusy("sanction");
    try {
      await apiClient.rawRequest(`/api/v1/moderation/users/${userId}/sanctions`, {
        method: "POST",
        body: JSON.stringify({
          kind: sanctionKind,
          reason,
          duration_minutes: Number(sanctionDuration) || 0,
        }),
      });
      toast.success("Санкция применена");
      setSanctionReason("");
      await loadCard();
    } catch (err) {
      toast.error((err as Error)?.message || "Не удалось применить санкцию");
    } finally {
      setBusy(null);
    }
  };

  const confirmRevoke = async () => {
    if (!userId || !revokeTarget) return;
    setBusy(revokeTarget.id);
    try {
      await apiClient.rawRequest(`/api/v1/moderation/users/${userId}/sanctions/${revokeTarget.id}`, {
        method: "DELETE",
      });
      toast.success("Санкция снята");
      setRevokeTarget(null);
      await loadCard();
    } catch (err) {
      toast.error((err as Error)?.message || "Не удалось снять санкцию");
    } finally {
      setBusy(null);
    }
  };

  const addNote = async () => {
    if (!userId) return;
    const body = noteBody.trim();
    if (!body) return;
    setBusy("note");
    try {
      await apiClient.rawRequest(`/api/v1/moderation/users/${userId}/notes`, {
        method: "POST",
        body: JSON.stringify({ body }),
      });
      setNoteBody("");
      await loadCard();
    } catch (err) {
      toast.error((err as Error)?.message || "Не удалось сохранить заметку");
    } finally {
      setBusy(null);
    }
  };

  const confirmDeleteNote = async () => {
    if (!userId || !noteDeleteTarget) return;
    setBusy(noteDeleteTarget.id);
    try {
      await apiClient.rawRequest(`/api/v1/moderation/users/${userId}/notes/${noteDeleteTarget.id}`, {
        method: "DELETE",
      });
      setNoteDeleteTarget(null);
      await loadCard();
    } catch (err) {
      toast.error((err as Error)?.message || "Не удалось удалить заметку");
    } finally {
      setBusy(null);
    }
  };

  if (!canReadModeration) return null;

  if (loading && !card) {
    return (
      <ModerationShell active="reports" isModerator={isModerator} isAdmin={isAdmin}>
        <div className="flex items-center gap-2 rounded-xl border border-border/70 bg-surface px-4 py-8 text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin" /> Загружаем карточку…
        </div>
      </ModerationShell>
    );
  }

  if (!card) {
    return (
      <ModerationShell active="reports" isModerator={isModerator} isAdmin={isAdmin}>
        <div className="rounded-xl border border-dashed border-border/70 bg-surface px-4 py-8 text-center">
          <p className="text-muted-foreground">Пользователь не найден</p>
          <Link to="/moderation/reports" className="mt-2 inline-block text-sm text-primary hover:underline">← К очереди жалоб</Link>
        </div>
      </ModerationShell>
    );
  }

  const u = card.user;
  const activeSanctions = card.sanctions.filter((s) => s.active);

  return (
    <ModerationShell active="reports" isModerator={isModerator} isAdmin={isAdmin}>
      <div className="space-y-4">
        {/* Header */}
        <header className="flex flex-wrap items-center gap-3">
          {u.avatar_url ? (
            <img src={storageUrl("post-images", u.avatar_url) || undefined} alt="" className="h-12 w-12 rounded-full object-cover" />
          ) : (
            <div className="h-12 w-12 rounded-full bg-muted" />
          )}
          <div className="min-w-0">
            <h1 className="flex flex-wrap items-center gap-2 text-xl font-bold">
              {u.display_name || u.username}
              <span className="text-sm font-normal text-muted-foreground">@{u.username}</span>
              {u.roles.map((r) => (
                <span key={r} className="rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[11px] text-primary">
                  {r}
                </span>
              ))}
              {activeSanctions.some((s) => s.kind === "ban") && (
                <span className={cn("rounded-full border px-2 py-0.5 text-[11px]", SANCTION_STYLES.ban)}>забанен</span>
              )}
            </h1>
            <p className="text-xs text-muted-foreground">
              {u.created_at ? `Регистрация ${format(safeDate(u.created_at), "dd.MM.yyyy")}` : ""}
              {u.is_online ? " · в сети" : ""}
            </p>
          </div>
          <a
            href={`/profile/${u.id}`}
            target="_blank"
            rel="noreferrer"
            className="ml-auto inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-primary"
          >
            <ExternalLink className="h-4 w-4" /> Профиль
          </a>
        </header>

        {/* Counters */}
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
          <Counter label="Аура" value={formatCompactNumber(u.aura)} />
          <Counter label="Посты" value={u.posts} />
          <Counter label="Комментарии" value={u.comments} />
          <Counter label="Апвоуты" value={u.likes_received} />
          <Counter label="Жалоб на него" value={card.reports_against.total} />
          <Counter label="Жалоб от него" value={card.reports_by.total} />
        </div>

        {/* Profile fields editor (moderator/admin; staff accounts admin-only) */}
        <section className="rounded-xl border border-border/70 bg-surface">
          <div className="flex items-center gap-2 border-b border-border/50 px-4 py-2.5">
            <UserCog className="h-4 w-4 text-primary" />
            <h2 className="font-semibold">Данные профиля</h2>
            {u.is_staff && isAdmin && (
              <span className="ml-auto text-xs text-muted-foreground">аккаунт сотрудника — доступно администратору</span>
            )}
          </div>
          <div className="space-y-3 px-4 py-3">
            {!isModerator ? (
              <p className="text-sm text-muted-foreground">Только просмотр. Редактирование доступно модераторам.</p>
            ) : u.is_staff && !isAdmin ? (
              <p className="text-sm text-muted-foreground">Это сотрудник платформы — изменять его профиль может только администратор.</p>
            ) : (
              <>
                <div className="grid gap-2 sm:grid-cols-2">
                  <label className="block text-xs text-muted-foreground">
                    Никнейм
                    <input
                      aria-label="Никнейм"
                      value={editDisplayName}
                      onChange={(e) => setEditDisplayName(e.target.value.slice(0, 100))}
                      placeholder="Никнейм"
                      className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary/50"
                    />
                  </label>
                  <label className="block text-xs text-muted-foreground">
                    Юзернейм
                    <input
                      aria-label="Юзернейм"
                      value={editUsername}
                      onChange={(e) => setEditUsername(e.target.value.slice(0, 20))}
                      placeholder="Юзернейм"
                      className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary/50"
                    />
                  </label>
                  <label className="block text-xs text-muted-foreground sm:col-span-2">
                    Описание профиля
                    <textarea
                      aria-label="Описание профиля"
                      value={editBio}
                      onChange={(e) => setEditBio(e.target.value.slice(0, 10000))}
                      placeholder="Описание профиля"
                      rows={2}
                      className="mt-1 w-full resize-none rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary/50"
                    />
                  </label>
                  <label className="block text-xs text-muted-foreground sm:col-span-2">
                    Флейр
                    <input
                      aria-label="Флейр"
                      value={editFlair}
                      onChange={(e) => setEditFlair(e.target.value)}
                      placeholder="Флейр"
                      className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary/50"
                    />
                  </label>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    className="gap-1.5"
                    onClick={saveProfileEdit}
                    disabled={busy === "profile"}
                  >
                    {busy === "profile" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                    Сохранить профиль
                  </Button>
                  {u.avatar_url && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="gap-1.5"
                      onClick={() => void patchUserProfile({ avatar_url: "" })}
                      disabled={busy === "profile"}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Сбросить аватар
                    </Button>
                  )}
                  <span className="text-xs text-muted-foreground">
                    Изменения попадут в журнал модерации, пользователь получит уведомление.
                  </span>
                </div>
              </>
            )}
          </div>
        </section>

        {/* Sanctions */}
        <section className="rounded-xl border border-border/70 bg-surface">
          <div className="flex items-center gap-2 border-b border-border/50 px-4 py-2.5">
            <Ban className="h-4 w-4 text-primary" />
            <h2 className="font-semibold">Санкции</h2>
            {activeSanctions.length > 0 && (
              <span className="ml-auto text-xs text-muted-foreground">
                активных: {activeSanctions.length}
              </span>
            )}
          </div>
          <div className="space-y-3 px-4 py-3">
            {!isModerator ? (
              <p className="text-sm text-muted-foreground">Только просмотр. Действия доступны модераторам.</p>
            ) : u.is_staff ? (
              <p className="text-sm text-muted-foreground">Это модератор или сотрудник платформы — санкции к персоналу не применяются.</p>
            ) : (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-2">
                  <Select value={sanctionKind} onValueChange={setSanctionKind}>
                    <SelectTrigger className="w-[170px]"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="warn">Предупреждение</SelectItem>
                      <SelectItem value="mute">Запрет писать</SelectItem>
                      <SelectItem value="ban">Блокировка</SelectItem>
                    </SelectContent>
                  </Select>
                  <Select value={sanctionDuration} onValueChange={setSanctionDuration}>
                    <SelectTrigger className="w-[150px]"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {DURATIONS.map((d) => (
                        <SelectItem key={d.value} value={d.value}>{d.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <textarea
                  value={sanctionReason}
                  onChange={(e) => setSanctionReason(e.target.value.slice(0, 2000))}
                  placeholder="Причина (её увидит пользователь)"
                  rows={2}
                  className="w-full resize-none rounded-md border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary/50"
                />
                <Button
                  size="sm"
                  variant={sanctionKind === "ban" ? "destructive" : "default"}
                  className="gap-1.5"
                  onClick={applySanction}
                  disabled={busy === "sanction"}
                >
                  {busy === "sanction" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Gavel className="h-4 w-4" />}
                  Применить
                </Button>
              </div>
            )}

            {card.sanctions.length === 0 ? (
              <p className="text-sm text-muted-foreground">Санкций не было.</p>
            ) : (
              <div className="space-y-2">
                {card.sanctions.map((s) => (
                  <div key={s.id} className="rounded-lg border border-border/50 bg-background/60 p-2.5">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className={cn("rounded-full border px-2 py-0.5 text-[11px] font-medium", SANCTION_STYLES[s.kind])}>
                        {SANCTION_LABELS[s.kind] ?? s.kind}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {s.issued_by ? `@${s.issued_by}` : "система"}
                        {s.created_at ? ` · ${formatShortRelativeTime(safeDate(s.created_at))}` : ""}
                      </span>
                      {s.expires_at && <span className="text-[11px] text-muted-foreground">до {format(safeDate(s.expires_at), "dd.MM.yyyy HH:mm")}</span>}
                      {s.revoked_at ? (
                        <span className="text-[11px] text-green-600">
                          снята{s.revoked_by ? ` @${s.revoked_by}` : ""}
                        </span>
                      ) : isModerator ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="ml-auto gap-1 text-xs"
                          onClick={() => setRevokeTarget(s)}
                          disabled={busy === s.id}
                        >
                          <Undo2 className="h-3.5 w-3.5" /> Снять
                        </Button>
                      ) : null}
                    </div>
                    <p className="mt-1 whitespace-pre-wrap break-words text-sm text-muted-foreground">{s.reason}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Notes */}
        <section className="rounded-xl border border-border/70 bg-surface">
          <div className="flex items-center gap-2 border-b border-border/50 px-4 py-2.5">
            <StickyNote className="h-4 w-4 text-primary" />
            <h2 className="font-semibold">Заметки</h2>
            <span className="ml-auto text-xs text-muted-foreground">видят только модераторы</span>
          </div>
          <div className="space-y-3 px-4 py-3">
            {isModerator && (
            <div className="space-y-2">
              <textarea
                value={noteBody}
                onChange={(e) => setNoteBody(e.target.value.slice(0, 4000))}
                placeholder="Внутренняя заметка о пользователе…"
                rows={2}
                className="w-full resize-none rounded-md border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary/50"
              />
              <Button size="sm" className="gap-1.5" onClick={addNote} disabled={busy === "note" || !noteBody.trim()}>
                {busy === "note" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                Добавить
              </Button>
            </div>
            )}
            {card.notes.length === 0 ? (
              <p className="text-sm text-muted-foreground">Заметок нет.</p>
            ) : (
              <div className="space-y-2">
                {card.notes.map((n) => (
                  <div key={n.id} className="rounded-lg border border-border/50 bg-background/60 p-2.5">
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <span>{n.author ? `@${n.author}` : "—"}</span>
                      {n.created_at && <span>· {formatShortRelativeTime(safeDate(n.created_at))}</span>}
                      {isModerator && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="ml-auto h-6 gap-1 px-2 text-xs"
                          onClick={() => setNoteDeleteTarget(n)}
                          disabled={busy === n.id}
                        >
                          <Trash2 className="h-3 w-3" /> Удалить
                        </Button>
                      )}
                    </div>
                    <p className="mt-1 whitespace-pre-wrap break-words text-sm">{n.body}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Reports */}
        <section className="rounded-xl border border-border/70 bg-surface">
          <div className="flex items-center gap-2 border-b border-border/50 px-4 py-2.5">
            <Flag className="h-4 w-4 text-primary" />
            <h2 className="font-semibold">Жалобы</h2>
          </div>
          <div className="space-y-4 px-4 py-3">
            <div>
              <p className="mb-2 text-sm font-medium">
                На него — {card.reports_against.total} {plural(card.reports_against.total, "жалоба", "жалобы", "жалоб")}
                {card.reports_against.open > 0 ? `, открытых ${card.reports_against.open}` : ""}
              </p>
              {card.reports_against.recent.length === 0 ? (
                <p className="text-sm text-muted-foreground">Жалоб нет.</p>
              ) : (
                <div className="space-y-2">
                  {card.reports_against.recent.map((r) => (
                    <ReportRow key={r.id} report={r} dateLocale={dateLocale} />
                  ))}
                </div>
              )}
            </div>
            <div>
              <p className="mb-2 text-sm font-medium">
                От него — {card.reports_by.total} {plural(card.reports_by.total, "жалоба", "жалобы", "жалоб")}
              </p>
              {card.reports_by.recent.length === 0 ? (
                <p className="text-sm text-muted-foreground">Не жаловался.</p>
              ) : (
                <div className="space-y-2">
                  {card.reports_by.recent.map((r) => (
                    <ReportRow key={r.id} report={r} dateLocale={dateLocale} />
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Activity log */}
        <section className="rounded-xl border border-border/70 bg-surface">
          <div className="flex flex-wrap items-center gap-2 border-b border-border/50 px-4 py-2.5">
            <AlertTriangle className="h-4 w-4 text-primary" />
            <h2 className="font-semibold">Действия</h2>
            <div className="ml-auto">
              <Select value={activityFilter} onValueChange={setActivityFilter}>
                <SelectTrigger className="h-8 w-[190px]"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Все действия</SelectItem>
                  {Object.entries(EVENT_LABELS).map(([value, label]) => (
                    <SelectItem key={value} value={value}>{label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="px-4 py-3">
            {activity.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {activityLoading ? "Загружаем…" : "Действий пока нет."}
              </p>
            ) : (
              <>
                <ol className="space-y-1.5">
                  {activity.map((a) => (
                    <li key={a.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                      <span className="text-muted-foreground">
                        {a.created_at ? format(safeDate(a.created_at), "dd.MM.yyyy HH:mm") : "—"}
                      </span>
                      <span>{EVENT_LABELS[a.event_type] ?? a.event_type}</span>
                      {a.link && (
                        <a
                          href={a.link}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                        >
                          <ExternalLink className="h-3 w-3" /> {a.target_type}
                        </a>
                      )}
                    </li>
                  ))}
                </ol>
                {activityCursor && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-3"
                    onClick={() => loadActivity(activityCursor, activityFilter, true)}
                    disabled={activityLoading}
                  >
                    {activityLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : "Показать ещё"}
                  </Button>
                )}
              </>
            )}
          </div>
        </section>
      </div>

      {/* Revoke confirmation */}
      <Dialog open={!!revokeTarget} onOpenChange={(open) => !open && setRevokeTarget(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Снять санкцию?</DialogTitle>
            <DialogDescription>
              {revokeTarget && `${SANCTION_LABELS[revokeTarget.kind] ?? revokeTarget.kind} перестанет действовать.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setRevokeTarget(null)}>Отмена</Button>
            <Button onClick={confirmRevoke} disabled={busy !== null} className="gap-1.5">
              {busy === revokeTarget?.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Undo2 className="h-4 w-4" />}
              Снять
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Note deletion */}
      <Dialog open={!!noteDeleteTarget} onOpenChange={(open) => !open && setNoteDeleteTarget(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Удалить заметку?</DialogTitle>
            <DialogDescription>Заметка будет удалена безвозвратно.</DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setNoteDeleteTarget(null)}>Отмена</Button>
            <Button variant="destructive" onClick={confirmDeleteNote} disabled={busy !== null} className="gap-1.5">
              {busy === noteDeleteTarget?.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              Удалить
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </ModerationShell>
  );
};

export default ModerationUser;
