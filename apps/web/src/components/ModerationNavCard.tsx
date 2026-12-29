import { useEffect, useState } from "react";
import { ChevronRight, Gavel } from "lucide-react";

import { PrefetchLink } from "@/components/PrefetchLink";
import { api } from "@/integrations/api/compat";
import { getCurrentUserMeta } from "@/utils/currentUserMeta";
import { useModerationCounters } from "@/hooks/useModerationCounters";

/**
 * Desktop sidebar entry point to the moderation area. Rendered for helpers,
 * moderators, admins (moderation surface) and developers (ticket queue only).
 * Mirrors the other sidebar panels (card surface, --card-radius, leading icon,
 * trailing chevron) and rides the shared 5-minute meta cache, so it costs no
 * extra requests.
 */
export const ModerationNavCard = () => {
  const [visible, setVisible] = useState(false);
  const [isModerator, setIsModerator] = useState(false);
  const [isTicketOnlyStaff, setIsTicketOnlyStaff] = useState(false);
  const counters = useModerationCounters(visible);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const { data: { user } } = await api.auth.getUser();
        if (!user) return;
        const meta = await getCurrentUserMeta(user.id);
        if (!alive) return;
        const roles = meta.roles ?? [];
        const mod = roles.some((r) => r === "helper" || r === "moderator" || r === "admin");
        const ticketOnly = roles.includes("developer") || roles.includes("curator");
        setIsModerator(mod);
        setIsTicketOnlyStaff(ticketOnly);
        setVisible(mod || ticketOnly);
      } catch {
        // Signed out or offline — stay hidden.
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  if (!visible) return null;

  const to = isTicketOnlyStaff && !isModerator ? "/moderation/tickets" : "/moderation";
  const badge = counters?.total ?? 0;
  return (
    <div className="overflow-clip rounded-[var(--card-radius)] border border-border/70 bg-surface">
      <PrefetchLink
        to={to}
        className="flex w-full items-center gap-2.5 px-3 py-3 text-sm font-medium transition-colors hover:bg-muted/60 sm:px-4"
      >
        <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border bg-muted">
          <Gavel className="h-4 w-4 text-primary" />
        </span>
        Модерация
        {badge > 0 && (
          <span className="ml-auto inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary/15 px-1.5 text-[11px] font-semibold tabular-nums leading-none text-primary">
            {badge > 99 ? "99+" : badge}
          </span>
        )}
        <ChevronRight className={`${badge > 0 ? "" : "ml-auto "}h-4 w-4 shrink-0 text-muted-foreground`} />
      </PrefetchLink>
    </div>
  );
};
