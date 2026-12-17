import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { formatDistanceToNow } from "date-fns";
import { Check, GitMerge, Loader2, Tags, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { apiClient } from "@/integrations/api/client";
import { invalidateTagsCatalog, useTagsCatalog } from "@/hooks/useTagsCatalog";
import { useModeratorGate } from "@/hooks/useModeratorGate";
import { useDateLocale } from "@/i18n/dateLocale";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { safeDate } from "@/utils/safeDate";
import { normalizeTag, type TrustedTag } from "@/utils/tags";

interface PendingTag {
  id: string;
  slug: string;
  name: string;
  status: string;
}

interface PendingTagThread {
  thread_id: string;
  public_id?: number | null;
  title: string;
  content: string;
  created_at: string;
  author_id?: string | null;
  author_username: string;
  tags: PendingTag[];
}

interface PendingResponse {
  items: PendingTagThread[];
  limit: number;
  offset: number;
}

/**
 * Admin feed of posts carrying grey (pending) tags. For each grey tag the admin
 * can promote it into the trusted dictionary, ban+remove it, or merge it into
 * an existing trusted tag (the grey spelling then behaves as an alias).
 */
const ModerationTags = () => {
  const { isAdmin, canReadModeration } = useModeratorGate();
  const dateLocale = useDateLocale();
  const catalog = useTagsCatalog();

  const [items, setItems] = useState<PendingTagThread[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<{ thread: PendingTagThread; tag: PendingTag } | null>(null);
  const [mergeTarget, setMergeTarget] = useState<{ thread: PendingTagThread; tag: PendingTag } | null>(null);
  const [mergeQuery, setMergeQuery] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data, error } = await apiClient.rawRequest<PendingResponse>(
        "/api/v1/moderation/tags/pending?limit=100",
      );
      if (error) throw error;
      const payload = data as unknown as Partial<PendingResponse> | null;
      setItems(Array.isArray(payload?.items) ? payload.items : []);
    } catch (err) {
      console.error("Error loading pending tag threads:", err);
      toast.error("Не удалось загрузить серые теги");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isAdmin) return;
    void load();
  }, [isAdmin, load]);

  const runAction = async (key: string, url: string, body?: unknown, successMsg?: string) => {
    setBusyKey(key);
    try {
      const { error } = await apiClient.rawRequest(url, {
        method: "POST",
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      if (error) throw error;
      if (successMsg) toast.success(successMsg);
      invalidateTagsCatalog();
      await load();
      return true;
    } catch (err) {
      console.error("Tag admin action failed:", err);
      toast.error("Не удалось выполнить действие");
      return false;
    } finally {
      setBusyKey(null);
    }
  };

  const approve = (tag: PendingTag) =>
    void runAction(
      `approve-${tag.id}`,
      `/api/v1/moderation/tags/${tag.id}/approve`,
      undefined,
      `Тег #${tag.name} добавлен в словарь`,
    );

  const confirmReject = async () => {
    if (!rejectTarget) return;
    const { tag } = rejectTarget;
    const ok = await runAction(
      `reject-${tag.id}`,
      `/api/v1/moderation/tags/${tag.id}/reject`,
      undefined,
      `Тег #${tag.name} удалён и заблокирован`,
    );
    if (ok) setRejectTarget(null);
  };

  const mergeInto = async (target: TrustedTag) => {
    if (!mergeTarget) return;
    const { tag } = mergeTarget;
    const ok = await runAction(
      `merge-${tag.id}`,
      `/api/v1/moderation/tags/${tag.id}/merge`,
      { target_tag_id: target.id },
      `Тег #${tag.name} объединён с #${target.name}`,
    );
    if (ok) {
      setMergeTarget(null);
      setMergeQuery("");
    }
  };

  const mergeCandidates = useMemo(() => {
    const q = normalizeTag(mergeQuery);
    const list = catalog.tags.filter((t) => t.slug !== mergeTarget?.tag.slug);
    if (!q) return list.slice(0, 12);
    return list
      .filter((t) => t.slug.includes(q) || normalizeTag(t.name).includes(q))
      .slice(0, 20);
  }, [catalog.tags, mergeQuery, mergeTarget]);

  if (!canReadModeration) return null;

  if (!isAdmin) {
    return (
      <div className="bg-background min-h-screen">
        <main className="mx-auto max-w-3xl p-4">
          <p className="text-sm text-muted-foreground">Раздел доступен только администраторам.</p>
        </main>
      </div>
    );
  }

  return (
    <div className="bg-background min-h-screen">
      <main className="mx-auto max-w-3xl space-y-5 p-4 pb-16">
        <header className="space-y-1">
          <Link to="/moderation" className="text-xs text-muted-foreground hover:text-foreground">
            ← Модерация
          </Link>
          <h1 className="flex items-center gap-2 text-2xl font-bold">
            <Tags className="h-5 w-5 text-primary" />
            Серые теги
          </h1>
          <p className="text-sm text-muted-foreground">
            Посты с тегами, которые пользователи добавили сами. Одобри тег, удали или слей с уже доверенным.
          </p>
        </header>

        {loading && items.length === 0 ? (
          <div className="flex items-center gap-2 text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin" /> Загружаем…
          </div>
        ) : items.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border/70 bg-surface/40 px-6 py-12 text-center">
            <p className="text-base font-semibold">Серых тегов нет</p>
            <p className="mt-1 text-sm text-muted-foreground">Все теги на постах уже в словаре.</p>
          </div>
        ) : (
          <div className="space-y-3">
            {items.map((thread) => {
              const href = thread.public_id ? `/thread/${thread.public_id}` : `/thread/${thread.thread_id}`;
              return (
                <article
                  key={thread.thread_id}
                  className="rounded-xl border border-border/70 bg-surface p-4"
                >
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span className="font-medium text-foreground/80">
                      {thread.author_username || "Аноним"}
                    </span>
                    <span>·</span>
                    <span>{formatDistanceToNow(safeDate(thread.created_at), { locale: dateLocale, addSuffix: true })}</span>
                    <Link
                      to={href}
                      className="ml-auto inline-flex items-center gap-1 text-primary hover:underline"
                    >
                      Открыть пост
                    </Link>
                  </div>

                  {thread.title && (
                    <h2 className="mt-2 break-words text-[15px] font-semibold leading-snug">
                      {thread.title}
                    </h2>
                  )}
                  {thread.content && (
                    <p className="mt-1 line-clamp-3 break-words text-sm leading-6 text-muted-foreground">
                      {thread.content}
                    </p>
                  )}

                  <div className="mt-3 space-y-2">
                    {thread.tags.map((tag) => {
                      const rejecting = busyKey === `reject-${tag.id}`;
                      const approving = busyKey === `approve-${tag.id}`;
                      const merging = busyKey === `merge-${tag.id}`;
                      const busy = approving || rejecting || merging;
                      return (
                        <div
                          key={tag.id}
                          className="flex flex-wrap items-center gap-2 rounded-lg border border-border/60 bg-muted/20 px-2.5 py-2"
                        >
                          <span className="rounded-md border border-border/60 bg-muted/50 px-1.5 py-0.5 text-xs font-medium text-muted-foreground">
                            #{tag.name}
                          </span>
                          <div className="ml-auto flex flex-wrap items-center gap-1.5">
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() => approve(tag)}
                              className="h-7 gap-1 px-2 text-xs"
                            >
                              {approving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                              В доверенные
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() => {
                                setMergeQuery("");
                                setMergeTarget({ thread, tag });
                              }}
                              className="h-7 gap-1 px-2 text-xs"
                            >
                              {merging ? <Loader2 className="h-3 w-3 animate-spin" /> : <GitMerge className="h-3 w-3" />}
                              Объединить
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() => setRejectTarget({ thread, tag })}
                              className="h-7 gap-1 px-2 text-xs text-destructive hover:border-destructive/40 hover:text-destructive"
                            >
                              {rejecting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
                              Удалить
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>

      <Dialog open={Boolean(rejectTarget)} onOpenChange={(open) => !open && setRejectTarget(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Удалить тег #{rejectTarget?.tag.name}?</DialogTitle>
            <DialogDescription>
              Тег будет снят со всех постов и навсегда заблокирован — добавить его снова будет нельзя
              (включая варианты по регистру и написанию).
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setRejectTarget(null)}>
              Отмена
            </Button>
            <Button
              variant="destructive"
              disabled={Boolean(rejectTarget && busyKey === `reject-${rejectTarget.tag.id}`)}
              onClick={() => void confirmReject()}
            >
              Удалить и заблокировать
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(mergeTarget)} onOpenChange={(open) => !open && setMergeTarget(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Объединить #{mergeTarget?.tag.name}</DialogTitle>
            <DialogDescription>
              Выбери доверенный тег. Все посты с серым тегом получат его, а #{mergeTarget?.tag.name}{" "}
              станет заменяться на него при вводе.
            </DialogDescription>
          </DialogHeader>
          <Input
            autoFocus
            value={mergeQuery}
            onChange={(event) => setMergeQuery(event.target.value)}
            placeholder="Поиск по словарю…"
          />
          <div className="max-h-56 overflow-y-auto rounded-lg border border-border/70 p-1">
            {mergeCandidates.length === 0 ? (
              <p className="px-2 py-4 text-center text-xs text-muted-foreground">Ничего не найдено</p>
            ) : (
              mergeCandidates.map((target) => (
                <button
                  key={target.id}
                  type="button"
                  disabled={Boolean(mergeTarget && busyKey === `merge-${mergeTarget.tag.id}`)}
                  onClick={() => void mergeInto(target)}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-primary transition-colors hover:bg-primary/10 disabled:opacity-50"
                >
                  #{target.name}
                </button>
              ))
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setMergeTarget(null)}>
              Отмена
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default ModerationTags;
