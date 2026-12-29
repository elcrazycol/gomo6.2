import { useState } from "react";
import { CheckCircle2, Loader2, Lock, RotateCcw } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { TicketAttachments } from "@/components/tickets/TicketAttachments";
import { TicketComposer } from "@/components/tickets/TicketComposer";
import type { Ticket, TicketAttachment } from "@/services/ticketsApi";
import { formatShortRelativeTime } from "@/utils/relativeTimeShort";
import { safeDate } from "@/utils/safeDate";
import { cn } from "@/lib/utils";

interface TicketThreadProps {
  ticket: Ticket;
  currentUserId: string;
  onSend: (body: string, attachments: TicketAttachment[]) => Promise<void>;
  onClose?: () => Promise<void>;
  onReopen?: () => Promise<void>;
}

/** Chat-like ticket conversation shared by the user page and moderation page. */
export const TicketThread = ({
  ticket,
  currentUserId,
  onSend,
  onClose,
  onReopen,
}: TicketThreadProps) => {
  const [actionBusy, setActionBusy] = useState<"close" | "reopen" | null>(null);

  const runAction = async (kind: "close" | "reopen") => {
    const fn = kind === "close" ? onClose : onReopen;
    if (!fn || actionBusy) return;
    setActionBusy(kind);
    try {
      await fn();
    } catch (err) {
      const e = err as { code?: string; message?: string };
      if (e.code === "ticket_already_closed") toast.error("Тикет уже закрыт");
      else if (e.code === "ticket_already_open") toast.error("Тикет уже открыт");
      else toast.error(e.message || "Не удалось выполнить действие");
    } finally {
      setActionBusy(null);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium",
            ticket.status === "open"
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600"
              : "border-border/70 bg-muted/40 text-muted-foreground",
          )}
        >
          {ticket.status === "open" ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
          {ticket.status === "open" ? "Открыт" : "Закрыт"}
        </span>
        <span className="text-xs text-muted-foreground">
          {ticket.message_count} {ticket.message_count === 1 ? "сообщение" : "сообщений"}
        </span>
        <div className="ml-auto flex items-center gap-2">
          {ticket.status === "open" && ticket.can_close && onClose && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void runAction("close")}
              disabled={actionBusy !== null}
            >
              {actionBusy === "close" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Lock className="h-3.5 w-3.5" />}
              Закрыть
            </Button>
          )}
          {ticket.status === "closed" && ticket.can_reopen && onReopen && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void runAction("reopen")}
              disabled={actionBusy !== null}
            >
              {actionBusy === "reopen" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
              Открыть снова
            </Button>
          )}
        </div>
      </div>

      <div className="space-y-2.5">
        {ticket.messages.map((message) => {
          const mine = message.author_id === currentUserId;
          const name = message.author_display_name?.trim() || message.author_username || "Пользователь";
          const initial = name.slice(0, 1).toUpperCase();
          return (
            <div
              key={message.id}
              className={cn("flex items-start gap-2.5", mine && "flex-row-reverse")}
            >
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-border/70 bg-muted text-xs font-semibold text-muted-foreground">
                {initial}
              </span>
              <div
                className={cn(
                  "min-w-0 max-w-[86%] rounded-2xl border px-3 py-2 sm:max-w-[75%]",
                  mine
                    ? "border-primary/25 bg-primary/10"
                    : "border-border/70 bg-surface",
                )}
              >
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                  <span className="font-medium text-foreground/85">{name}</span>
                  {message.is_staff && (
                    <span className="rounded-full border border-primary/30 bg-primary/10 px-1.5 py-px text-[10px] font-medium text-primary">
                      Команда
                    </span>
                  )}
                  <span>{formatShortRelativeTime(safeDate(message.created_at))}</span>
                </div>
                {message.body && (
                  <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed">
                    {message.body}
                  </p>
                )}
                <TicketAttachments attachments={message.attachments} />
              </div>
            </div>
          );
        })}
      </div>

      {ticket.can_reply ? (
        <TicketComposer
          userId={currentUserId}
          onSubmit={onSend}
          placeholder="Написать сообщение…"
          submitLabel="Отправить"
        />
      ) : (
        <div className="rounded-xl border border-border/70 bg-muted/20 px-3.5 py-3 text-sm text-muted-foreground">
          {ticket.status === "closed"
            ? "Тикет закрыт. Новые сообщения недоступны."
            : "Нельзя отправить сообщение в этот тикет."}
        </div>
      )}
    </div>
  );
};
