import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Ban, Check, Link2, Loader2, Pencil, RotateCcw, Search, Star, Tag, Unlink, X,
} from "lucide-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

interface TagAlias {
  id: string;
  slug: string;
  name: string;
  status: string;
}

interface AdminTag {
  id: string;
  slug: string;
  name: string;
  status: "trusted" | "pending" | "alias" | "rejected" | string;
  merged_into?: string;
  merged_into_slug?: string;
  merged_into_name?: string;
  canonical_id?: string;
  canonical_slug?: string;
  canonical_name?: string;
  canonical_status?: string;
  thread_count: number;
  aliases: TagAlias[];
}

interface TagsPage {
  items: AdminTag[];
  total: number;
}

async function apiJson<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await api.fetch(url, options);
  const json = await res.json().catch(() => null);
  if (!res.ok || json?.success === false) {
    throw new Error((json && (json.error || json.message)) || `Ошибка ${res.status}`);
  }
  return (json?.data ?? json) as T;
}

const STATUS_LABELS: Record<string, string> = {
  trusted: "доверенный",
  pending: "на проверке",
  alias: "алиас",
  rejected: "заблокирован",
};

const STATUS_STYLES: Record<string, string> = {
  trusted: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
  pending: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  alias: "border-sky-500/40 bg-sky-500/10 text-sky-300",
  rejected: "border-destructive/50 bg-destructive/10 text-red-300",
};

const FILTERS = ["all", "trusted", "pending", "alias", "rejected"] as const;

const TagsAdmin = () => {
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [busy, setBusy] = useState<string | null>(null);

  const [aliasSource, setAliasSource] = useState<AdminTag | null>(null);
  const [aliasTargetId, setAliasTargetId] = useState("");

  const [renameTarget, setRenameTarget] = useState<AdminTag | null>(null);
  const [renameName, setRenameName] = useState("");
  const [renameSlug, setRenameSlug] = useState("");

  const query = useQuery({
    queryKey: ["admin-tags"],
    queryFn: () => apiJson<TagsPage>("/api/v1/admin/tags"),
  });

  const tags = useMemo(() => query.data?.items ?? [], [query.data]);

  // Keep modal form state in sync when the target row is refreshed.
  useEffect(() => {
    if (!renameTarget) return;
    const fresh = tags.find((t) => t.id === renameTarget.id);
    if (fresh) setRenameTarget(fresh);
  }, [tags, renameTarget?.id]);

  const counts = useMemo(() => {
    const out: Record<string, number> = { all: tags.length, trusted: 0, pending: 0, alias: 0, rejected: 0 };
    for (const tag of tags) out[tag.status] = (out[tag.status] ?? 0) + 1;
    return out;
  }, [tags]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase().replace(/^#/, "");
    return tags.filter((tag) => {
      if (statusFilter !== "all" && tag.status !== statusFilter) return false;
      if (!q) return true;
      return (
        tag.slug.toLowerCase().includes(q) ||
        tag.name.toLowerCase().includes(q) ||
        (tag.canonical_slug ?? "").toLowerCase().includes(q) ||
        (tag.merged_into_slug ?? "").toLowerCase().includes(q)
      );
    });
  }, [tags, search, statusFilter]);

  const aliasOptions = useMemo(() => {
    if (!aliasSource) return [];
    return tags
      .filter((t) => t.id !== aliasSource.id && t.status !== "rejected")
      .sort((a, b) => a.slug.localeCompare(b.slug));
  }, [tags, aliasSource]);

  const runAction = async (
    key: string,
    url: string,
    method: "POST" | "PATCH" | "DELETE",
    body: unknown | undefined,
    successMsg: string,
  ) => {
    setBusy(key);
    try {
      await apiJson(url, {
        method,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      toast.success(successMsg);
      setAliasSource(null);
      setAliasTargetId("");
      setRenameTarget(null);
      await qc.invalidateQueries({ queryKey: ["admin-tags"] });
      return true;
    } catch (err) {
      toast.error((err as Error)?.message || "Не удалось выполнить действие");
      return false;
    } finally {
      setBusy(null);
    }
  };

  const openAlias = (tag: AdminTag) => {
    setAliasSource(tag);
    setAliasTargetId("");
  };

  const submitAlias = async () => {
    if (!aliasSource || !aliasTargetId) return;
    const target = tags.find((t) => t.id === aliasTargetId);
    await runAction(
      `alias-${aliasSource.id}`,
      `/api/v1/admin/tags/${aliasSource.id}/alias`,
      "POST",
      { target_tag_id: aliasTargetId },
      target
        ? `#${aliasSource.name} перенаправлен на #${target.canonical_name || target.name}`
        : "Тег перенаправлен",
    );
  };

  const promoteAlias = async (tag: AdminTag) => {
    const sourceId = tag.canonical_id || tag.merged_into;
    if (!sourceId) return;
    await runAction(
      `promote-${tag.id}`,
      `/api/v1/admin/tags/${sourceId}/alias`,
      "POST",
      { target_tag_id: tag.id },
      `#${tag.name} теперь основной тег`,
    );
  };

  const unlinkAlias = async (tag: AdminTag) => {
    await runAction(
      `unlink-${tag.id}`,
      `/api/v1/admin/tags/${tag.id}/unlink`,
      "POST",
      { status: "trusted" },
      `#${tag.name} снова самостоятельный тег`,
    );
  };

  const blockTag = async (tag: AdminTag) => {
    const extra = tag.aliases?.length ? ` и ${tag.aliases.length} алиас(ов)` : "";
    if (!window.confirm(`Заблокировать #${tag.name}${extra}? Тег будет снят со всех тредов.`)) return;
    await runAction(
      `block-${tag.id}`,
      `/api/v1/admin/tags/${tag.id}/block`,
      "POST",
      undefined,
      `#${tag.name} заблокирован`,
    );
  };

  const unblockTag = async (tag: AdminTag) => {
    await runAction(
      `unblock-${tag.id}`,
      `/api/v1/admin/tags/${tag.id}/unblock`,
      "POST",
      undefined,
      `#${tag.name} разблокирован`,
    );
  };

  const openRename = (tag: AdminTag) => {
    setRenameTarget(tag);
    setRenameName(tag.name);
    setRenameSlug(tag.slug);
  };

  const submitRename = async () => {
    if (!renameTarget) return;
    const body: Record<string, string> = {};
    if (renameName.trim() !== renameTarget.name) body.name = renameName.trim();
    if (renameSlug.trim() !== renameTarget.slug) body.slug = renameSlug.trim();
    if (Object.keys(body).length === 0) {
      setRenameTarget(null);
      return;
    }
    await runAction(
      `rename-${renameTarget.id}`,
      `/api/v1/admin/tags/${renameTarget.id}`,
      "PATCH",
      body,
      `Тег #${renameName.trim()} сохранён`,
    );
  };

  if (query.isLoading) {
    return (
      <div className="flex items-center gap-2 text-muted-foreground">
        <Loader2 className="h-5 w-5 animate-spin" /> Загружаем словарь тегов…
      </div>
    );
  }

  if (query.isError) {
    return (
      <Card>
        <CardContent className="flex flex-col items-start gap-3 p-6">
          <p className="text-sm text-destructive">
            Не удалось загрузить теги: {(query.error as Error)?.message || "ошибка"}
          </p>
          <Button variant="outline" onClick={() => query.refetch()}>
            Повторить
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <Tag className="h-6 w-6 text-emerald-400" /> Теги
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Словарь топик-тегов: смена основного тега, алиасы произвольных тегов, переименование и блокировка.
            Все изменения применяются транзакционно и попадают в журнал модерации.
          </p>
        </div>
        <div className="text-right text-xs text-muted-foreground">
          всего тегов: <span className="font-semibold text-foreground">{counts.all}</span>
        </div>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Фильтры</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {FILTERS.map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => setStatusFilter(value)}
                className={cn(
                  "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                  statusFilter === value
                    ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                    : "border-border text-muted-foreground hover:border-foreground/30 hover:text-foreground",
                )}
              >
                {value === "all" ? "Все" : STATUS_LABELS[value] ?? value} · {counts[value] ?? 0}
              </button>
            ))}
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Поиск по названию, slug или основному тегу…"
              className="pl-9"
            />
          </div>
        </CardContent>
      </Card>

      {visible.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border/70 px-6 py-12 text-center text-sm text-muted-foreground">
          Теги не найдены
        </div>
      ) : (
        <div className="space-y-2.5">
          {visible.map((tag) => {
            const isAlias = tag.status === "alias";
            const isRejected = tag.status === "rejected";
            const aliasCount = tag.aliases?.length ?? 0;
            const canonicalName = tag.canonical_name || tag.merged_into_name;
            const canonicalSlug = tag.canonical_slug || tag.merged_into_slug;
            return (
              <Card key={tag.id} className="overflow-hidden">
                <div className="flex flex-wrap items-start gap-3 p-4">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-base font-semibold">#{tag.name}</span>
                      <span className="rounded bg-muted/60 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                        {tag.slug}
                      </span>
                      <span
                        className={cn(
                          "rounded-full border px-2 py-0.5 text-[11px] font-medium",
                          STATUS_STYLES[tag.status] ?? "border-border text-muted-foreground",
                        )}
                      >
                        {STATUS_LABELS[tag.status] ?? tag.status}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {tag.thread_count} {tag.thread_count === 1 ? "тред" : tag.thread_count < 5 && tag.thread_count > 0 ? "треда" : "тредов"}
                      </span>
                    </div>

                    {isAlias && canonicalSlug && (
                      <p className="flex flex-wrap items-center gap-1.5 text-sm text-sky-300">
                        <Link2 className="h-3.5 w-3.5" />
                        Алиас основного тега{" "}
                        <span className="font-medium">#{canonicalName || canonicalSlug}</span>
                        <span className="font-mono text-xs text-muted-foreground">({canonicalSlug})</span>
                      </p>
                    )}

                    {aliasCount > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        <span>Алиасы:</span>
                        {tag.aliases.map((alias) => (
                          <span
                            key={alias.id}
                            className="rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-sky-300"
                            title={`${alias.slug} (${alias.status})`}
                          >
                            #{alias.name}
                          </span>
                        ))}
                      </div>
                    )}

                    {tag.merged_into && !isAlias && (
                      <p className="text-xs text-muted-foreground">
                        Перенаправлен на #{tag.merged_into_name || tag.merged_into_slug}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                    {isAlias && (
                      <>
                        {tag.canonical_id && (
                          <Button
                            size="sm"
                            variant="default"
                            className="h-8 gap-1.5"
                            onClick={() => void promoteAlias(tag)}
                            disabled={busy !== null}
                            title="Сделать этот алиас новым основным тегом, а старый основной — его алиасом"
                          >
                            <Star className="h-3.5 w-3.5" /> Сделать основным
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-8 gap-1.5"
                          onClick={() => void unlinkAlias(tag)}
                          disabled={busy !== null}
                        >
                          {busy === `unlink-${tag.id}` ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Unlink className="h-3.5 w-3.5" />
                          )}
                          Снять алиас
                        </Button>
                      </>
                    )}

                    {!isRejected && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 gap-1.5"
                        onClick={() => openAlias(tag)}
                        disabled={busy !== null}
                      >
                        <Link2 className="h-3.5 w-3.5" />
                        {isAlias ? "Сменить алиас" : "Алиасить к…"}
                      </Button>
                    )}

                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 gap-1.5"
                      onClick={() => openRename(tag)}
                      disabled={busy !== null}
                    >
                      <Pencil className="h-3.5 w-3.5" /> Переименовать
                    </Button>

                    {isRejected ? (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 gap-1.5 text-emerald-300"
                        onClick={() => void unblockTag(tag)}
                        disabled={busy !== null}
                      >
                        {busy === `unblock-${tag.id}` ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RotateCcw className="h-3.5 w-3.5" />
                        )}
                        Разблокировать
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 gap-1.5 text-red-300 hover:text-red-200"
                        onClick={() => void blockTag(tag)}
                        disabled={busy !== null}
                      >
                        {busy === `block-${tag.id}` ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Ban className="h-3.5 w-3.5" />
                        )}
                        Заблокировать
                      </Button>
                    )}
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Alias / re-point modal */}
      {aliasSource && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-2xl">
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 font-semibold">
                <Link2 className="h-4 w-4 text-emerald-400" />
                {aliasSource.status === "alias" ? "Сменить алиас" : "Алиасить тег"} #{aliasSource.name}
              </h2>
              <button
                type="button"
                onClick={() => setAliasSource(null)}
                className="rounded p-1 text-muted-foreground hover:text-foreground"
                aria-label="Закрыть"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Все треды и алиасы #{aliasSource.name} будут перенаправлены на выбранный основной тег.
              Если выбрать алиас этого же тега — он станет новым основным.
            </p>
            <div className="mt-4">
              <label className="mb-1 block text-xs text-muted-foreground">Новый основной тег</label>
              <select
                value={aliasTargetId}
                onChange={(e) => setAliasTargetId(e.target.value)}
                className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary/50"
              >
                <option value="">Выберите тег…</option>
                {aliasOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    #{opt.name} ({opt.slug}) — {STATUS_LABELS[opt.status] ?? opt.status}
                    {opt.status === "alias" && opt.canonical_slug ? ` → ${opt.canonical_slug}` : ""}
                    {opt.status === "alias" && opt.canonical_id === aliasSource.id ? " · станет основным" : ""}
                  </option>
                ))}
              </select>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <Button variant="outline" onClick={() => setAliasSource(null)} disabled={busy !== null}>
                Отмена
              </Button>
              <Button
                onClick={() => void submitAlias()}
                disabled={!aliasTargetId || busy !== null}
                className="gap-1.5"
              >
                {busy?.startsWith("alias-") ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Check className="h-4 w-4" />
                )}
                Применить
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Rename modal */}
      {renameTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-2xl">
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 font-semibold">
                <Pencil className="h-4 w-4 text-emerald-400" /> Переименовать #{renameTarget.name}
              </h2>
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="rounded p-1 text-muted-foreground hover:text-foreground"
                aria-label="Закрыть"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-xs text-muted-foreground">Название (до 40 символов)</label>
                <Input
                  value={renameName}
                  onChange={(e) => setRenameName(e.target.value)}
                  placeholder="Название тега"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted-foreground">Slug (нормализуется: строчные, дефисы)</label>
                <Input
                  value={renameSlug}
                  onChange={(e) => setRenameSlug(e.target.value)}
                  placeholder="slug"
                  className="font-mono"
                />
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <Button variant="outline" onClick={() => setRenameTarget(null)} disabled={busy !== null}>
                Отмена
              </Button>
              <Button
                onClick={() => void submitRename()}
                disabled={!renameName.trim() || !renameSlug.trim() || busy !== null}
                className="gap-1.5"
              >
                {busy?.startsWith("rename-") ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Check className="h-4 w-4" />
                )}
                Сохранить
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default TagsAdmin;
