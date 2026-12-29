import { useCallback, useEffect, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Bug, LifeBuoy, Loader2, Plus } from "lucide-react";
import { toast } from "sonner";

import { useAuth } from "@/hooks/useAuth";
import { notifyModerationCountersChanged } from "@/hooks/useModerationCounters";
import { ticketsApi, type Ticket, type TicketAttachment, type TicketKind, type TicketSummary } from "@/services/ticketsApi";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { TicketComposer } from "@/components/tickets/TicketComposer";
import { TicketThread } from "@/components/tickets/TicketThread";
import { formatShortRelativeTime } from "@/utils/relativeTimeShort";
import { safeDate } from "@/utils/safeDate";
import { cn } from "@/lib/utils";

const KIND_META: Record<TicketKind, { title: string; hint: string; slug: string }> = {
  bug: {
    title: "Тикеты о багах",
    hint: "Сообщите о проблеме — разработчик и администрация увидят тикет.",
    slug: "bugs",
  },
  admin: {
    title: "Связь с администрацией",
    hint: "Обращение к модерации и администрации сайта.",
    slug: "admin",
  },
};

/** User-facing ticket list + thread (routes /tickets/bugs[/:id], /tickets/admin[/:id]). */
const Tickets = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const { ticketId } = useParams();

  const kind: TicketKind = location.pathname.startsWith("/tickets/admin") ? "admin" : "bug";
  const meta = KIND_META[kind];
  const listPath = `/tickets/${meta.slug}`;

  const [items, setItems] = useState<TicketSummary[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [loadingTicket, setLoadingTicket] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);

  const loadList = useCallback(async () => {
    setLoadingList(true);
    try {
      setItems(await ticketsApi.listMine(kind));
    } catch {
      toast.error("Не удалось загрузить тикеты");
    } finally {
      setLoadingList(false);
    }
  }, [kind]);

  useEffect(() => {
    if (ticketId) return;
    void loadList();
  }, [ticketId, kind, loadList]);

  useEffect(() => {
    if (!ticketId) {
      setTicket(null);
      return;
    }
    let alive = true;
    setLoadingTicket(true);
    ticketsApi
      .get(ticketId)
      .then((data) => {
        if (alive) setTicket(data);
      })
      .catch((err) => {
        const e = err as { message?: string };
        if (alive) {
          setTicket(null);
          toast.error(e.message || "Не удалось загрузить тикет");
        }
      })
      .finally(() => {
        if (alive) setLoadingTicket(false);
      });
    return () => {
      alive = false;
    };
  }, [ticketId]);

  const handleCreate = async (body: string, attachments: TicketAttachment[]) => {
    const created = await ticketsApi.create(kind, body, attachments);
    setCreateOpen(false);
    notifyModerationCountersChanged();
    toast.success("Тикет отправлен");
    if (created?.id) navigate(`${listPath}/${created.id}`);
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
    const fresh = await ticketsApi.get(ticket.id);
    setTicket(fresh);
  };

  const handleClose = async () => {
    if (!ticket) return;
    await ticketsApi.close(ticket.id);
    await refreshTicket();
    notifyModerationCountersChanged();
    toast.success("Тикет закрыт");
  };

  const handleReopen = async () => {
    if (!ticket) return;
    await ticketsApi.reopen(ticket.id);
    await refreshTicket();
    notifyModerationCountersChanged();
    toast.success("Тикет открыт снова");
  };

  if (!user) return null;

  return (
    <div className="min-h-screen bg-background">
      <main className="mx-auto max-w-2xl space-y-4 px-4 pb-16 pt-4">
        <div className="flex items-center gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-border/70 bg-muted">
            {kind === "bug" ? (
              <Bug className="h-5 w-5 text-primary" />
            ) : (
              <LifeBuoy className="h-5 w-5 text-primary" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-bold leading-tight">{meta.title}</h1>
            <p className="mt-0.5 text-xs text-muted-foreground">{meta.hint}</p>
          </div>
          {!ticketId && (
            <Button
              type="button"
              size="icon"
              aria-label="Новый тикет"
              title="Новый тикет"
              onClick={() => setCreateOpen(true)}
              className="h-9 w-9 shrink-0 rounded-full"
            >
              <Plus className="h-4 w-4" />
            </Button>
          )}
        </div>

        {ticketId ? (
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="-ml-2 gap-1.5 text-muted-foreground"
              onClick={() => navigate(listPath)}
            >
              <ArrowLeft className="h-4 w-4" />
              К списку
            </Button>

            {loadingTicket ? (
              <div className="flex items-center gap-2 rounded-xl border border-border/70 bg-surface px-4 py-8 text-muted-foreground">
                <Loader2 className="h-5 w-5 animate-spin" /> Загружаем тикет…
              </div>
            ) : ticket ? (
              <TicketThread
                ticket={ticket}
                currentUserId={user.id}
                onSend={handleSend}
                onClose={ticket.can_close ? handleClose : undefined}
                onReopen={ticket.can_reopen ? handleReopen : undefined}
              />
            ) : (
              <p className="rounded-xl border border-dashed border-border/70 bg-muted/20 px-4 py-10 text-center text-sm text-muted-foreground">
                Тикет не найден
              </p>
            )}
          </>
        ) : loadingList ? (
          <div className="flex items-center gap-2 rounded-xl border border-border/70 bg-surface px-4 py-8 text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin" /> Загружаем тикеты…
          </div>
        ) : items.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border/70 bg-muted/20 px-4 py-10 text-center">
            <p className="text-sm text-muted-foreground">Тикетов пока нет</p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="mt-3 gap-1.5"
              onClick={() => setCreateOpen(true)}
            >
              <Plus className="h-4 w-4" />
              Создать тикет
            </Button>
          </div>
        ) : (
          <div className="space-y-2">
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => navigate(`${listPath}/${item.id}`)}
                className="block w-full rounded-xl border border-border/70 bg-surface px-3.5 py-3 text-left transition-colors hover:bg-muted/30"
              >
                <div className="flex items-center gap-2">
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
                  <span className="text-[11px] text-muted-foreground">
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
      </main>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{kind === "bug" ? "Сообщить о баге" : "Связаться с администрацией"}</DialogTitle>
            <DialogDescription>
              Опишите проблему и при необходимости прикрепите фото или видео.
            </DialogDescription>
          </DialogHeader>
          <TicketComposer
            userId={user.id}
            onSubmit={handleCreate}
            autoFocus
            placeholder={kind === "bug" ? "Что сломалось? Опишите шаги…" : "Опишите вопрос…"}
          />
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default Tickets;
