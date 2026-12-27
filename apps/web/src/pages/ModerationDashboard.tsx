import { useEffect, useState } from "react";
import { AlertTriangle, Flag, Gauge, LifeBuoy, Loader2, Scale, ScrollText } from "lucide-react";
import { toast } from "sonner";

import { apiClient } from "@/integrations/api/client";
import { useModeratorGate } from "@/hooks/useModeratorGate";
import { useModerationCounters } from "@/hooks/useModerationCounters";
import { ModerationShell } from "@/components/moderation/ModerationShell";

interface Stats {
  open_reports: number;
  open_targets: number;
  oldest_open_seconds: number;
  median_response_seconds: number;
  reports_today: number;
  actions_today: number;
  open_appeals: number;
  computed_at: string;
}

/** Human-readable duration: 45 с · 12 мин · 3 ч 20 мин · 2 д. */
const humanDuration = (seconds: number): string => {
  if (!seconds || seconds <= 0) return "—";
  if (seconds < 60) return `${Math.round(seconds)} с`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} мин`;
  const hours = Math.floor(minutes / 60);
  const restMin = minutes % 60;
  if (hours < 24) return restMin ? `${hours} ч ${restMin} мин` : `${hours} ч`;
  const days = Math.floor(hours / 24);
  return `${days} д.`;
};

function StatCard({
  label,
  value,
  hint,
  icon,
  accent,
}: {
  label: string;
  value: string;
  hint?: string;
  icon: React.ReactNode;
  accent?: "default" | "warn" | "good";
}) {
  return (
    <div
      className={
        accent === "warn"
          ? "rounded-xl border border-orange-500/30 bg-orange-500/[0.04] px-4 py-3"
          : accent === "good"
            ? "rounded-xl border border-emerald-500/30 bg-emerald-500/[0.04] px-4 py-3"
            : "rounded-xl border border-border/70 bg-surface px-4 py-3"
      }
    >
      <div className="flex items-center gap-2 text-xs text-muted-foreground">{icon}{label}</div>
      <div className="mt-1.5 text-2xl font-bold leading-none tabular-nums">{value}</div>
      {hint && <div className="mt-1.5 text-[11px] text-muted-foreground">{hint}</div>}
    </div>
  );
}

/**
 * Moderation dashboard (route /moderation): queue depth, response time and the
 * day's activity in one request. Readable by helpers (read-only role).
 */
const ModerationDashboard = () => {
  const { isModerator, isAdmin, canReadModeration } = useModeratorGate();
  const counters = useModerationCounters(canReadModeration);
  const [stats, setStats] = useState<Stats | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!canReadModeration) return;
    let alive = true;
    setLoading(true);
    apiClient
      .rawRequest<Stats>("/api/v1/moderation/stats")
      .then(({ data, error }) => {
        if (error) throw error;
        if (alive) setStats((data as Stats) ?? null);
      })
      .catch(() => {
        if (alive) toast.error("Не удалось загрузить сводку");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [canReadModeration]);

  if (!canReadModeration) return null;

  return (
    <ModerationShell active="overview" isModerator={isModerator} isAdmin={isAdmin}>
      {loading ? (
        <div className="flex items-center gap-2 rounded-xl border border-border/70 bg-surface px-4 py-8 text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin" /> Загружаем сводку…
        </div>
      ) : !stats ? (
        <p className="rounded-xl border border-dashed border-border/70 bg-surface px-4 py-8 text-center text-sm text-muted-foreground">
          Сводка недоступна
        </p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            <StatCard
              label="Открытых жалоб"
              value={String(stats.open_reports)}
              hint={`${stats.open_targets} объект(ов) в очереди`}
              icon={<Flag className="h-3.5 w-3.5" />}
              accent={stats.open_reports > 0 ? "warn" : "good"}
            />
            <StatCard
              label="Самая старая жалоба"
              value={humanDuration(stats.oldest_open_seconds)}
              hint={stats.open_reports === 0 ? "очередь пуста" : "ждёт обработки"}
              icon={<AlertTriangle className="h-3.5 w-3.5" />}
            />
            <StatCard
              label="Медиана реакции"
              value={humanDuration(stats.median_response_seconds)}
              hint="за последние 7 дней"
              icon={<Gauge className="h-3.5 w-3.5" />}
            />
            <StatCard
              label="Жалоб сегодня"
              value={String(stats.reports_today)}
              icon={<Flag className="h-3.5 w-3.5" />}
            />
            <StatCard
              label="Действий сегодня"
              value={String(stats.actions_today)}
              icon={<ScrollText className="h-3.5 w-3.5" />}
            />
            <StatCard
              label="Апелляций в ожидании"
              value={String(stats.open_appeals)}
              icon={<Scale className="h-3.5 w-3.5" />}
              accent={stats.open_appeals > 0 ? "warn" : "default"}
            />
            {isModerator && (
              <StatCard
                label="Открытых тикетов"
                value={String(counters?.open_tickets ?? 0)}
                icon={<LifeBuoy className="h-3.5 w-3.5" />}
                accent={(counters?.open_tickets ?? 0) > 0 ? "warn" : "default"}
              />
            )}
          </div>
        </>
      )}
    </ModerationShell>
  );
};

export default ModerationDashboard;
