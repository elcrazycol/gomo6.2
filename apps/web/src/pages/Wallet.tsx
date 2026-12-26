import { useState, useEffect, useCallback } from "react";
import { ArrowRight, Copy, Check } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/integrations/api/compat";
import { TransferDialog } from "@/components/TransferDialog";
import { CurrencyIcon } from "@/components/CurrencyIcon";
import { TransactionItem, TransactionItemData } from "@/components/TransactionItem";
import { TransactionDetail } from "@/components/TransactionDetail";
import { formatDropsLabel } from "@/utils/formatDropsLabel";
import { Button } from "@/components/ui/button";

type FilterType = "all" | "transfer_send" | "transfer_receive" | "reward" | "gift" | "bots" | "clawback";

const FILTERS: { key: FilterType; label: string; types?: string }[] = [
  { key: "all", label: "Все" },
  { key: "transfer_send", label: "Отправлено", types: "transfer_send" },
  { key: "transfer_receive", label: "Получено", types: "transfer_receive" },
  {
    key: "reward",
    label: "Награды",
    types: "quest_reward,daily_reward,pass_reward,pass_chest_reward",
  },
  { key: "gift", label: "Подарки", types: "gift_send,gift_upgrade" },
  { key: "bots", label: "Боты", types: "bot_payment,bot_payout" },
  { key: "clawback", label: "Списания", types: "quest_clawback,gem_clawback" },
];

export default function Wallet() {
  const [address, setAddress] = useState("");
  const [dropsBalance, setDropsBalance] = useState(0);
  const [copied, setCopied] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [selectedTx, setSelectedTx] = useState<TransactionItemData | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [transactions, setTransactions] = useState<TransactionItemData[]>([]);
  const [activeFilter, setActiveFilter] = useState<FilterType>("all");
  const [loading, setLoading] = useState(true);

  const getToken = async () => {
    const session = await api.auth.getSession();
    return session.data.session?.access_token;
  };

  const fetchWallet = useCallback(async () => {
    try {
      const token = await getToken();
      if (!token) return;
      const res = await fetch("/api/v1/drops/wallet", {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (data.success) {
        setAddress(data.data.address);
        setDropsBalance(data.data.drops ?? 0);
      }
    } catch { /* silent */ }
  }, []);

  const fetchTransactions = useCallback(async () => {
    try {
      const token = await getToken();
      if (!token) return;
      // Drops are the primary wallet; gems stay hidden until the optional
      // paid layer returns.
      const active = FILTERS.find((f) => f.key === activeFilter);
      const typeParam = active?.types ? `&type=${encodeURIComponent(active.types)}` : "";
      const res = await fetch(`/api/v1/drops/history?currency=drops&limit=50${typeParam}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (data.success) {
        setTransactions(data.data || []);
      }
    } catch { /* silent */ }
  }, [activeFilter]);

  useEffect(() => {
    setLoading(true);
    Promise.all([fetchWallet(), fetchTransactions()]).finally(() => setLoading(false));
  }, [fetchWallet, fetchTransactions]);

  const handleCopy = async () => {
    if (!address) return;
    await navigator.clipboard.writeText(address);
    setCopied(true);
    toast.success("Адрес скопирован");
    setTimeout(() => setCopied(false), 2000);
  };

  const handleTransferSuccess = () => {
    fetchWallet();
    fetchTransactions();
  };

  return (
    <div className="max-w-lg mx-auto px-4 py-6 space-y-6">
      {/* Balance Card */}
      <div className="bg-surface border border-border rounded-xl p-6">
        <div className="flex items-center gap-2 text-muted-foreground text-sm mb-2">
          <CurrencyIcon kind="drops" className="w-4 h-4" />
          Баланс дропсов
        </div>
        <p className="text-3xl font-bold tracking-tight">
          {dropsBalance.toLocaleString("ru-RU")}{" "}
          <span className="text-base font-normal text-muted-foreground">
            {formatDropsLabel(dropsBalance)}
          </span>
        </p>

        {/* Wallet address */}
        {address && (
          <div className="flex items-center gap-2 mt-3 text-sm">
            <code className="font-mono text-muted-foreground bg-muted px-2 py-1 rounded">{address}</code>
            <button
              type="button"
              onClick={handleCopy}
              className="p-1 rounded-md hover:bg-muted transition-colors"
              title="Копировать адрес"
            >
              {copied ? <Check className="w-4 h-4 text-green-500" /> : <Copy className="w-4 h-4 text-muted-foreground" />}
            </button>
          </div>
        )}

        <div className="mt-4">
          <Button
            onClick={() => setTransferOpen(true)}
            variant="default"
            size="lg"
            className="flex w-full items-center justify-center gap-2"
          >
            <ArrowRight className="w-4 h-4" />
            Отправить дропсы
          </Button>
        </div>
      </div>

      {/* Transaction History */}
      <div>
        <h2 className="text-lg font-semibold mb-3">История операций</h2>

        <div className="flex gap-1 bg-muted rounded-lg p-1 mb-4 overflow-x-auto">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => setActiveFilter(f.key)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                activeFilter === f.key
                  ? "bg-background shadow-sm text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {loading ? (
          <div className="text-center py-8 text-muted-foreground text-sm">Загрузка...</div>
        ) : transactions.length === 0 ? (
          <div className="text-center py-8 text-muted-foreground text-sm">
            {activeFilter === "all" ? "Пока нет операций" : "Нет операций этого типа"}
          </div>
        ) : (
          <div className="divide-y divide-border">
            {transactions.map((tx) => (
              <TransactionItem
                key={tx.id}
                transaction={tx}
                onSelect={(t) => { setSelectedTx(t); setDetailOpen(true); }}
              />
            ))}
          </div>
        )}
      </div>

      {/* Dialogs */}
      <TransferDialog
        open={transferOpen}
        onOpenChange={setTransferOpen}
        currentBalance={dropsBalance}
        onSuccess={handleTransferSuccess}
      />
      <TransactionDetail
        open={detailOpen}
        onOpenChange={setDetailOpen}
        transaction={selectedTx}
      />
    </div>
  );
}
