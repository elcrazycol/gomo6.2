import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { BarChart3, Eye, Loader2, MousePointerClick } from "lucide-react";
import { toast } from "sonner";

import { apiClient } from "@/integrations/api/client";
import { useModeratorGate } from "@/hooks/useModeratorGate";
import { Button } from "@/components/ui/button";

interface FeedStatsSummary {
  impressions: number;
  clicks: number;
  ctr: number;
}

interface FeedStatsDay {
  day: string;
  impressions: number;
  clicks: number;
  ctr: number;
}

interface FeedStatsItem {
  item_type: string;
  item_id: string;
  title: string;
  content: string;
  author_username: string;
  impressions: number;
  clicks: number;
  ctr: number;
}

interface FeedStatsPayload {
  days: number;
  summary: FeedStatsSummary;
  daily: FeedStatsDay[];
  top_items: FeedStatsItem[];
}

const pct = (value: number): string => `${(value * 100).toFixed(1)}%`;
const num = (value: number): string => new Intl.NumberFormat("ru-RU").format(value);

/** Minimal admin analytics for feed impressions / clicks / CTR. */
const ModerationFeedStats = () => {
  const { canReadModeration } = useModeratorGate();
  const [days, setDays] = useState(7);
  const [data, setData] = useState<FeedStatsPayload | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!canReadModeration) return;
    let alive = true;
    setLoading(true);
    apiClient
      .rawRequest<FeedStatsPayload>(`/api/v1/moderation/feed-stats?days=${days}`)
      .then(({ data: payload }) => {
        if (alive) setData((payload ?? null) as unknown as FeedStatsPayload | null);
      })
      .catch(() => {
        if (alive) toast.error("Не удалось загрузить статистику ленты");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [canReadModeration, days]);

  if (!canReadModeration) return null;

  const maxImpressions = Math.max(1, ...(data?.daily ?? []).map((d) => d.impressions));

  return (
    <div className="bg-background min-h-screen">
      <main className="mx-auto max-w-4xl space-y-5 p-4 pb-16">
        <header className="space-y-1">
          <Link to="/moderation" className="text-xs text-muted-foreground hover:text-foreground">
            ← Модерация
          </Link>
          <h1 className="flex items-center gap-2 text-2xl font-bold">
            <BarChart3 className="h-5 w-5 text-primary" />
            Статистика ленты
          </h1>
          <p className="text-sm text-muted-foreground">
            Показы карточек и открытия постов из ленты за период.
          </p>
        </header>

        <div className="flex gap-2">
          {[7, 30].map((d) => (
            <Button
              key={d}
              size="sm"
              variant={days === d ? "default" : "outline"}
              onClick={() => setDays(d)}
            >
              {d} дней
            </Button>
          ))}
        </div>

        {loading && !data ? (
          <div className="flex items-center gap-2 text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin" /> Загружаем…
          </div>
        ) : !data ? (
          <p className="text-sm text-muted-foreground">Статистика недоступна</p>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-xl border border-border/70 bg-surface px-4 py-3">
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Eye className="h-3.5 w-3.5" /> Показы
                </div>
                <div className="mt-1 text-2xl font-bold leading-none">{num(data.summary.impressions)}</div>
              </div>
              <div className="rounded-xl border border-border/70 bg-surface px-4 py-3">
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <MousePointerClick className="h-3.5 w-3.5" /> Клики
                </div>
                <div className="mt-1 text-2xl font-bold leading-none">{num(data.summary.clicks)}</div>
              </div>
              <div className="rounded-xl border border-border/70 bg-surface px-4 py-3">
                <div className="text-xs text-muted-foreground">CTR</div>
                <div className="mt-1 text-2xl font-bold leading-none">{pct(data.summary.ctr)}</div>
              </div>
            </div>

            <section className="rounded-xl border border-border/70 bg-surface p-4">
              <h2 className="mb-3 text-sm font-semibold">По дням</h2>
              {data.daily.length === 0 ? (
                <p className="text-sm text-muted-foreground">Пока нет событий.</p>
              ) : (
                <div className="space-y-2">
                  {data.daily.map((d) => (
                    <div key={d.day} className="flex items-center gap-3 text-sm">
                      <span className="w-24 shrink-0 tabular-nums text-muted-foreground">{d.day}</span>
                      <div className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-muted/50">
                        <div
                          className="h-full rounded-full bg-primary/70"
                          style={{ width: `${Math.max(2, Math.round((d.impressions / maxImpressions) * 100))}%` }}
                        />
                      </div>
                      <span className="w-28 shrink-0 text-right tabular-nums text-xs text-muted-foreground">
                        {num(d.impressions)} / {num(d.clicks)} · {pct(d.ctr)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="rounded-xl border border-border/70 bg-surface p-4">
              <h2 className="mb-3 text-sm font-semibold">Топ постов</h2>
              {data.top_items.length === 0 ? (
                <p className="text-sm text-muted-foreground">Пока нет данных.</p>
              ) : (
                <div className="space-y-2">
                  {data.top_items.map((item) => {
                    const text = item.title || item.content || "Без текста";
                    return (
                      <div
                        key={`${item.item_type}:${item.item_id}`}
                        className="flex items-start gap-3 rounded-lg border border-border/50 bg-muted/10 px-3 py-2"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium">{text}</div>
                          <div className="truncate text-[11px] text-muted-foreground">
                            {item.item_type === "thread" ? "тред" : "пост стены"}
                            {item.author_username ? ` · @${item.author_username}` : ""}
                          </div>
                        </div>
                        <div className="shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                          <div>{num(item.impressions)} показов</div>
                          <div>{num(item.clicks)} кликов · {pct(item.ctr)}</div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  );
};

export default ModerationFeedStats;
