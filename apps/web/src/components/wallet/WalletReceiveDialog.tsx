import { useEffect, useRef, useState } from "react";
import { Check, Copy, QrCode } from "lucide-react";
import { toast } from "sonner";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useQrDataUrl } from "@/components/profile/qr/useQrDataUrl";

export interface WalletReceiveDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  address: string;
}

/** «Получить» — QR + wallet code for receiving drops. */
export function WalletReceiveDialog({ open, onOpenChange, address }: WalletReceiveDialogProps) {
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | null>(null);
  const qrSrc = useQrDataUrl(address, {
    dark: "#15121e",
    light: "#ffffff",
    enabled: open && Boolean(address),
  });

  useEffect(() => {
    if (!open) setCopied(false);
  }, [open]);

  useEffect(
    () => () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    },
    [],
  );

  const handleCopy = async () => {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      toast.success("Код кошелька скопирован");
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Не удалось скопировать код");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="wallet-receive-dialog w-[calc(100%-32px)] max-w-sm gap-0 overflow-hidden rounded-3xl p-0">
        <DialogHeader className="items-center gap-1.5 px-6 pb-0 pt-6 text-center sm:items-center sm:text-center">
          <span className="wallet-receive-icon" aria-hidden="true">
            <QrCode className="h-5 w-5" />
          </span>
          <DialogTitle className="text-lg font-bold tracking-tight">Получить дропсы</DialogTitle>
          <DialogDescription className="text-center text-xs leading-relaxed text-muted-foreground">
            Покажите QR-код или передайте отправителю код кошелька.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col items-center gap-3.5 px-6 pb-6 pt-5">
          <div className="wallet-receive-qr">
            {qrSrc ? (
              <img src={qrSrc} alt="QR-код кошелька" draggable={false} />
            ) : (
              <div className="wallet-receive-qr-skeleton" aria-hidden="true" />
            )}
          </div>

          <div className="wallet-receive-code">
            <span className="wallet-receive-code-label">Код кошелька</span>
            <code>{address || "…"}</code>
          </div>

          <Button
            type="button"
            onClick={handleCopy}
            disabled={!address}
            className="h-11 w-full gap-2 rounded-2xl text-sm font-semibold"
          >
            {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            {copied ? "Скопировано" : "Скопировать код"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
