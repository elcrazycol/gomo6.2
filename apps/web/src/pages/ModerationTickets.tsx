import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Bug, LifeBuoy, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { useModeratorGate } from "@/hooks/useModeratorGate";
import { notifyModerationCountersChanged, useModerationCounters } from "@/hooks/useModerationCounters";
import { wsService } from "@/services/websocket";
import {
  ticketsApi,
  type Ticket,
  type TicketAttachment,
  type TicketKind,
  type TicketSummary,
} from "@/services/ticketsApi";
import { Button } from "@/components/ui/button";
import { ModerationShell } from "@/components/moderation/ModerationShell";
import { TicketThread } from "@/components/tickets/TicketThread";
import { formatShortRelativeTime } from "@/utils/relativeTimeShort";
import { safeDate } from "@/utils/safeDate";
import { cn } from "@/lib/utils";

const KIND_TABS: Array<{ kind: TicketKind; label: string; icon: typeof Bug }> = [
  { kind: "bug", label: "Баги", icon: Bug },
  { kind: "admin", label: "Обращения", icon: LifeBuoy },
];

const STATUS_TABS: Array<{ value: "open" | "closed" | "all"; label: string }> = [
  { value: "open", label: "Открытые" },
  { value: "closed", label: "Закрытые" },
  { value: "all", label: "Все" },
];

/** Moderation ticket queue (route /moderation/tickets). Role-gated per kind. */
const ModerationTickets = () => {
  const {
    user,
    isModerator,
    isAdmin,
    canReadModeration,
    canAccessBugTickets,
    canAccessAdminTickets,
    canViewTickets,
  } = useModeratorGate(true);
  const counters = useModerationCounters(canReadModeration);

  const [activeKind, setActiveKind] = useState<TicketKind>("bug");
  const [status, setStatus] = useState<"open" | "closed" | "all">("open");
  const [items, setItems] = useState<TicketSummary[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [loadingTicket, setLoadingTicket] = useState(false);

  const availableKinds = KIND_TABS.filter((tab) =>
    tab.kind === "bug" ? canAccessBugTickets : canAccessAdminTickets,
  ).map((tab) => tab.kind);
  const kind = availableKinds.includes(activeKind) ? activeKind : availableKinds[0];

  const loadList = useCallback(async () => {
    if (!kind) return;
    setLoadingList(true);
    try {
      const data = await ticketsApi.listStaff(kind, status);
      setItems(data);
      notifyModerationCountersChanged();
    } catch {
      toast.error("Не удалось загрузить тикеты");
    } finally {
      setLoadingList(false);
    }
  }, [kind, status]);

  const loadTicket = useCallback(async (id: string) => {
    setLoadingTicket(true);
    try {
      setTicket(await ticketsApi.get(id));
    } catch (err) {
      const e = err as { message?: string };
      setTicket(null);
      toast.error(e.message || "Не удалось загрузить тикет");
    } finally {
      setLoadingTicket(false);
    }
  }, []);

  useEffect(() => {
    if (!canReadModeration || selectedId) return;
    void loadList();
  }, [canReadModeration, selectedId, loadList]);

  useEffect(() => {
    if (!selectedId) {
      setTicket(null);
      return;
    }
    void loadTicket(selectedId);
  }, [selectedId, loadTicket]);

  useEffect(() => {
    if (!canReadModeration) return;
    wsService.subscribe("moderation");
    const unsubNew = wsService.on("new_ticket", () => {
      void loadList();
    });
    const unsubUpdated = wsService.on("ticket_updated", () => {
      if (selectedId) void loadTicket(selectedId);
      else void loadList();
    });
    return () => {
      unsubNew();
      unsubUpdated();
      wsService.unsubscribe("moderation");
    };
  }, [canReadModeration, selectedId, loadList, loadTicket]);

  if (!canReadModeration || !user) return null;
  if (!canViewTickets || !kind) return null;

  const kindLabel = kind === "bug" ? "Тикеты о багах" : "Обращения к администрации";
  const countForKind = (k: TicketKind): number =>
    k === "bug" ? counters.open_bug_tickets : counters.open_admin_tickets;

  const openTicket = (id: string) => {
    setSelectedId(id);
    setTicket(null);
  };

  const backToList = () => {
    setSelectedId(null);
    setTicket(null);
    void loadList();
  };

  const handleSend = async (body: string, attachments: TicketAttachment[]) => {
    if (!ticket) return;
    const message = await ticketsApi.addMessage(ticket.id, body, attachments);
    setTicket((prev) =>
      prev
        ? {
            ...prev,
            messages: [...prev.messages, message],
            message_count: prev.message_count + 1,
            last_message: message.body,
            updated_at: message.created_at,
          }
        : prev,
    );
  };

  const refreshTicket = async () => {
    if (!ticket) return;
    setTicket(await ticketsApi.get(ticket.id));
    await loadList();
    notifyModerationCountersChanged();
  };

  const handleClose = async () => {
    if (!ticket) return;
    await ticketsApi.close(ticket.id);
    await refreshTicket();
    toast.success("Тикет закрыт");
  };

  const handleReopen = async () => {
    if (!ticket) return;
    await ticketsApi.reopen(ticket.id);
    await refreshTicket();
    toast.success("Тикет открыт снова");
  };

  return (
    <ModerationShell
      active="tickets"
      isModerator={isModerator}
      isAdmin={isAdmin}
      canViewTickets={canViewTickets}
      ticketsOnly={!isModerator && !isAdmin}
    >
      {selectedId ? (
        <>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="-ml-2 gap-1.5 text-muted-foreground"
            onClick={backToList}
          >
            <ArrowLeft className="h-4 w-4" />
            К списку тикетов
          </Button>

          {loadingTicket ? (
            <div className="flex items-center gap-2 rounded-xl border border-border/70 bg-surface px-4 py-8 text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin" /> Загружаем тикет…
            </div>
          ) : ticket ? (
            <div className="space-y-3">
              <div className="rounded-xl border border-border/70 bg-surface px-4 py-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-semibold">
                    {ticket.author_display_name?.trim() || ticket.author_username}
                  </span>
                  <span className="text-xs text-muted-foreground">@{ticket.author_username}</span>
                  <span className="ml-auto text-xs text-muted-foreground">
                    {kind === "bug" ? "Баг" : "Обращение"} ·{" "}
                    {formatShortRelativeTime(safeDate(ticket.created_at))}
                  </span>
                </div>
              </div>
              <TicketThread
                ticket={ticket}
                currentUserId={user.id}
                onSend={handleSend}
                onClose={ticket.can_close ? handleClose : undefined}
                onReopen={ticket.can_reopen ? handleReopen : undefined}
              />
            </div>
          ) : (
            <p className="rounded-xl border border-dashed border-border/70 bg-muted/20 px-4 py-10 text-center text-sm text-muted-foreground">
              Тикет не найден
            </p>
          )}
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {availableKinds.length > 1 && (
              <div className="flex items-center gap-1 rounded-lg border border-border/70 bg-surface p-1">
                {KIND_TABS.filter((tab) => availableKinds.includes(tab.kind)).map((tab) => {
                  const Icon = tab.icon;
                  const active = kind === tab.kind;
                  const count = countForKind(tab.kind);
                  return (
                    <button
                      key={tab.kind}
                      type="button"
                      onClick={() => {
                        setActiveKind(tab.kind);
                        setSelectedId(null);
                      }}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors",
                        active
                          ? "bg-primary/10 text-primary"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      {tab.label}
                      {count > 0 && (
                        <span className="rounded-full bg-primary/15 px-1.5 text-[10px] font-semibold tabular-nums text-primary">
                          {count > 99 ? "99+" : count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
            {availableKinds.length <= 1 && (
              <h1 className="text-base font-semibold">{kindLabel}</h1>
            )}
            <div className="ml-auto flex items-center gap-1">
              {STATUS_TABS.map((tab) => (
                <button
                  key={tab.value}
                  type="button"
                  onClick={() => setStatus(tab.value)}
                  className={cn(
                    "rounded-md px-2 py-1 text-xs transition-colors",
                    status === tab.value
                      ? "bg-foreground/[0.06] font-medium text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {loadingList ? (
            <div className="flex items-center gap-2 rounded-xl border border-border/70 bg-surface px-4 py-8 text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin" /> Загружаем тикеты…
            </div>
          ) : items.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border/70 bg-muted/20 px-4 py-12 text-center text-muted-foreground">
              Тикетов нет
            </p>
          ) : (
            <div className="space-y-2">
              {items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => openTicket(item.id)}
                  className="block w-full rounded-xl border border-border/70 bg-surface px-3.5 py-3 text-left transition-colors hover:bg-muted/30"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={cn(
                        "rounded-full border px-2 py-0.5 text-[11px] font-medium",
                        item.status === "open"
                          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600"
                          : "border-border/60 bg-muted/40 text-muted-foreground",
                      )}
                    >
                      {item.status === "open" ? "Открыт" : "Закрыт"}
                    </span>
                    <span className="text-xs font-medium">
                      {item.author_display_name?.trim() || item.author_username}
                    </span>
                    <span className="text-[11px] text-muted-foreground">@{item.author_username}</span>
                    <span className="ml-auto text-[11px] text-muted-foreground">
                      {item.message_count} сообщ. · {formatShortRelativeTime(safeDate(item.updated_at))}
                    </span>
                  </div>
                  <p className="mt-1.5 line-clamp-2 whitespace-pre-wrap break-words text-sm text-foreground/90">
                    {item.last_message.trim() || "Вложение"}
                  </p>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </ModerationShell>
  );
};

export default ModerationTickets;
