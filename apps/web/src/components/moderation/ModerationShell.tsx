import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  BarChart3, Eye, Flag, Gauge, LifeBuoy, Scale, ScrollText, Tags, Users,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { useModerationCounters } from "@/hooks/useModerationCounters";

export type ModerationSection =
  | "overview"
  | "reports"
  | "appeals"
  | "staff"
  | "audit"
  | "feed-stats"
  | "tags"
  | "tickets"
  | "users";

interface NavItem {
  key: ModerationSection;
  to: string;
  label: string;
  icon: typeof Flag;
  adminOnly?: boolean;
}

const NAV_ITEMS: NavItem[] = [
  { key: "overview", to: "/moderation", label: "Обзор", icon: Gauge },
  { key: "reports", to: "/moderation/reports", label: "Очередь жалоб", icon: Flag },
  { key: "appeals", to: "/moderation/appeals", label: "Апелляции", icon: Scale },
  { key: "tickets", to: "/moderation/tickets", label: "Тикеты", icon: LifeBuoy },
  { key: "staff", to: "/moderation/staff", label: "Персонал", icon: Users },
  { key: "audit", to: "/moderation/audit", label: "Журнал действий", icon: ScrollText },
  { key: "feed-stats", to: "/moderation/feed-stats", label: "Статистика ленты", icon: BarChart3 },
  { key: "tags", to: "/moderation/tags", label: "Серые теги", icon: Tags, adminOnly: true },
];

interface ModerationShellProps {
  active: ModerationSection;
  /** Content-moderation actions are available (moderator or admin). */
  isModerator?: boolean;
  isAdmin?: boolean;
  /** Show the support-tickets tab (moderator/curator/developer/admin). */
  canViewTickets?: boolean;
  /** Render only the ticket tab (developer/curator without other mod tabs). */
  ticketsOnly?: boolean;
  children: ReactNode;
}

/**
 * Minimal moderation layout: a single quiet tab strip with a hidden scrollbar
 * (custom underline active state) and the page content. No title header or
 * role chrome — the global site header already carries the moderation entry.
 */
export const ModerationShell = ({
  active,
  isModerator = false,
  isAdmin = false,
  canViewTickets,
  ticketsOnly = false,
  children,
}: ModerationShellProps) => {
  const canAct = isModerator || isAdmin;
  const showTickets = canViewTickets ?? (isModerator || isAdmin);
  const counters = useModerationCounters(true);
  const items = NAV_ITEMS.filter((item) => {
    if (item.key === "tickets") return showTickets;
    if (ticketsOnly) return false;
    return !item.adminOnly || isAdmin;
  });
  const badgeFor = (key: ModerationSection): number => {
    if (!counters) return 0;
    if (key === "reports") return counters.open_reports;
    if (key === "appeals") return counters.open_appeals;
    if (key === "tickets") return counters.open_tickets;
    return 0;
  };

  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto max-w-5xl px-3 pb-16 pt-2 sm:px-4">
        <nav
          aria-label="Разделы модерации"
          className="mb-4 flex items-center gap-4 overflow-x-auto border-b border-border/50 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {items.map((item) => {
            const Icon = item.icon;
            const isActive = active === item.key;
            return (
              <Link
                key={item.key}
                to={item.to}
                aria-label={item.label}
                aria-current={isActive ? "page" : undefined}
                className={cn(
                  "relative inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap py-2.5 text-[13px] font-medium transition-colors",
                  isActive ? "text-primary" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon className="h-3.5 w-3.5 shrink-0 opacity-80" />
                {item.label}
                {badgeFor(item.key) > 0 && (
                  <span
                    aria-hidden="true"
                    className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary/15 px-1 text-[10px] font-semibold tabular-nums leading-none text-primary"
                  >
                    {badgeFor(item.key) > 99 ? "99+" : badgeFor(item.key)}
                  </span>
                )}
                {isActive && (
                  <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-primary" />
                )}
              </Link>
            );
          })}
        </nav>

        <main className="min-w-0 space-y-4">
          {!canAct && !ticketsOnly && (
            <div
              role="status"
              className="flex items-start gap-2 rounded-xl border border-border/70 bg-muted/30 px-3.5 py-2.5 text-sm text-muted-foreground"
            >
              <Eye className="mt-0.5 h-4 w-4 shrink-0" />
              <span>Режим просмотра: роль helper позволяет читать очередь и журнал, но не менять контент и не выдавать санкции.</span>
            </div>
          )}
          {children}
        </main>
      </div>
    </div>
  );
};

export default ModerationShell;
