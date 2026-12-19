import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { motion, useReducedMotion } from "motion/react";
import { formatCompactNumber } from "@/utils/formatNumber";
import { ActiEye } from "@/components/ActiEye";

/** Profile-page ActiEye switch — temporarily off, see the render block below. */
const SHOW_ACTIEYE = false;
import { morphOrigin, pressFeedback } from "@/lib/motion";
import type { Profile } from "./types";

export interface ProfileStatsProps {
  profile: Profile;
  /** Whether this viewer may see the summary (owner, or public stats not hidden). */
  show: boolean;
  /** Opens the wall tab (used by the views counter — each wall post shows its own). */
  onOpenWall: () => void;
}


/** One clickable stat of the inline row — number + label, X-style. */
function Stat({
  value,
  label,
  onClick,
  title,
}: {
  value: ReactNode;
  label: string;
  onClick?: () => void;
  title?: string;
}) {
  const reduceMotion = useReducedMotion();
  return (
    <motion.button
      type="button"
      onClick={onClick}
      title={title}
      style={morphOrigin({ y: 0.5 })}
      {...pressFeedback(reduceMotion)}
      className="inline-flex items-baseline gap-1 whitespace-nowrap rounded px-1 py-0.5 transition-[text-shadow] duration-150 hover:[text-shadow:0_2px_3px_rgb(0_0_0_/_0.3)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="text-sm sm:text-base font-semibold leading-none tabular-nums">{value}</span>
      <span className="text-[11px] sm:text-xs text-muted-foreground leading-none">{label}</span>
    </motion.button>
  );
}


/**
 * Stats summary — rendered inside the "card" background variant or standalone.
 * A single X-style inline row (posts/comments, likes, views, garma) with
 * ActiEye pinned to the right edge of the same row.
 */
export function ProfileStats({ profile, show, onOpenWall }: ProfileStatsProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();

  if (!show) return null;

  const posts = profile.post_count ?? ((profile.thread_count ?? 0) + (profile.wall_post_count ?? 0));

  return (
    <div className="flex items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {/* Записи (сабы + стена) / Комментарии — объединённый счётчик */}
        <Stat
          value={
            <>
              {posts}/{profile.comment_count ?? 0}
            </>
          }
          label={t("profile.postsComments")}
          title={t("profile.posts")}
          onClick={() => navigate(`/stats?metric=posts&user=${profile.id}`)}
        />
        <span className="text-muted-foreground/50 select-none">·</span>
        <Stat
          value={formatCompactNumber(profile.likes_received_count ?? 0)}
          label={t("profile.likes")}
          onClick={() => navigate(`/stats?metric=likes&user=${profile.id}`)}
        />
        <span className="text-muted-foreground/50 select-none">·</span>
        {/* Total unique views across the author's wall posts —
            clicks open the wall, where each post shows its own
            counter. */}
        <Stat
          value={formatCompactNumber(profile.views_received_count ?? 0)}
          label={t("profile.views")}
          onClick={onOpenWall}
        />
        <span className="text-muted-foreground/50 select-none">·</span>
        <Stat
          value={formatCompactNumber(profile.garma)}
          label={t("profile.karma")}
          onClick={() => navigate(`/stats?metric=garma&user=${profile.id}`)}
        />
      </div>
      {/* ActiEye — круг, прижат к правому краю строки.
          Скрыт на время редизайна профиля: статистика и так плотная, а виджет
          вёл себя как второй аватар. Код оставлен целым — вернуть = true. */}
      {SHOW_ACTIEYE && (
        <motion.div style={morphOrigin({ x: 1 })}>
          <ActiEye className="mr-1" />
        </motion.div>
      )}
    </div>
  );
}
