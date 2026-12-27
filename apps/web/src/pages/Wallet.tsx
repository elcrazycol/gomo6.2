import { useState, useEffect, useCallback, useMemo } from "react";
import { ArrowUpRight, Coins, QrCode } from "lucide-react";

import { api } from "@/integrations/api/compat";
import { useAuth } from "@/hooks/useAuth";
import { TransferDialog } from "@/components/TransferDialog";
import { WalletCard } from "@/components/wallet/WalletCard";
import { WalletReceiveDialog } from "@/components/wallet/WalletReceiveDialog";
import { TransactionItem, TransactionItemData } from "@/components/TransactionItem";
import { TransactionDetail } from "@/components/TransactionDetail";
import "./Wallet.css";
import { PROFILE_CACHE_INVALIDATE_EVENT, profileCacheInvalidateUserId } from "@/utils/profileCacheEvents";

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

interface DayGroup {
  key: string;
  label: string;
  items: TransactionItemData[];
}

function dayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function dayLabel(dateStr: string): string {
  const date = new Date(dateStr);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diffDays = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  if (diffDays === 0) return "Сегодня";
  if (diffDays === 1) return "Вчера";
  return date.toLocaleDateString("ru-RU", {
    day: "numeric",
    month: "long",
    ...(date.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

function groupTransactionsByDay(transactions: TransactionItemData[]): DayGroup[] {
  const groups: DayGroup[] = [];
  const index = new Map<string, DayGroup>();
  for (const tx of transactions) {
    const date = new Date(tx.created_at);
    const key = dayKey(date);
    let group = index.get(key);
    if (!group) {
      group = { key, label: dayLabel(tx.created_at), items: [] };
      index.set(key, group);
      groups.push(group);
    }
    group.items.push(tx);
  }
  return groups;
}

export default function Wallet() {
  const { user } = useAuth();
  const [address, setAddress] = useState("");
  const [dropsBalance, setDropsBalance] = useState(0);
  const [walletLoading, setWalletLoading] = useState(true);
  const [receiveOpen, setReceiveOpen] = useState(false);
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
    } catch {
      /* silent */
    } finally {
      setWalletLoading(false);
    }
  }, []);

  const fetchTransactions = useCallback(async () => {
    setLoading(true);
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
    } catch {
      /* silent */
    } finally {
      setLoading(false);
    }
  }, [activeFilter]);

  useEffect(() => {
    void fetchWallet();
  }, [fetchWallet]);

  useEffect(() => {
    void fetchTransactions();
  }, [fetchTransactions]);

  // Balance changes (transfer, gift, pass/daily reward, bot payment) arrive as
  // profile-cache invalidations from the realtime bridge; refetch quietly so
  // the wallet does not stay stale until a remount.
  useEffect(() => {
    const onInvalidate = (event: Event) => {
      const changed = profileCacheInvalidateUserId(event);
      if (changed && user?.id && changed !== user.id) return;
      void fetchWallet();
      void fetchTransactions();
    };
    window.addEventListener(PROFILE_CACHE_INVALIDATE_EVENT, onInvalidate);
    return () => window.removeEventListener(PROFILE_CACHE_INVALIDATE_EVENT, onInvalidate);
  }, [user?.id, fetchWallet, fetchTransactions]);

  const handleTransferSuccess = () => {
    void fetchWallet();
    void fetchTransactions();
  };

  const groupedTransactions = useMemo(
    () => groupTransactionsByDay(transactions),
    [transactions],
  );

  const activeFilterLabel = FILTERS.find((f) => f.key === activeFilter)?.label ?? "Все";

  return (
    <div className="wallet-page mx-auto w-full max-w-md px-4 pb-24 pt-5">
      <header className="mb-5">
        <h1 className="text-[28px] font-black leading-none tracking-[-0.06em]">gpay</h1>
      </header>

      <WalletCard
        balance={dropsBalance}
        address={address}
        user={user}
        loading={walletLoading}
      />

      <div className="wallet-actions">
        <button
          type="button"
          className="wallet-action wallet-action--receive"
          onClick={() => setReceiveOpen(true)}
        >
          <QrCode aria-hidden="true" />
          Получить
        </button>
        <button
          type="button"
          className="wallet-action wallet-action--send"
          onClick={() => setTransferOpen(true)}
        >
          <ArrowUpRight aria-hidden="true" />
          Отправить
        </button>
      </div>

      <section className="wallet-history" aria-labelledby="wallet-history-title">
        <div className="wallet-history-head">
          <h2 id="wallet-history-title" className="wallet-history-title">
            История операций
          </h2>
          {!loading && transactions.length > 0 && (
            <span className="wallet-history-count">{transactions.length}</span>
          )}
        </div>

        <div className="wallet-filters" role="tablist" aria-label="Фильтр операций">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              role="tab"
              aria-selected={activeFilter === f.key}
              onClick={() => setActiveFilter(f.key)}
              className="wallet-filter"
            >
              {f.label}
            </button>
          ))}
        </div>

        {loading && transactions.length === 0 ? (
          <div className="wallet-tx-card wallet-history-skeleton" aria-label="Загрузка истории">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="wallet-skeleton-row" aria-hidden="true">
                <span className="wallet-skeleton-icon" />
                <span className="wallet-skeleton-lines">
                  <span className="wallet-skeleton-line is-title" />
                  <span className="wallet-skeleton-line is-sub" />
                </span>
                <span className="wallet-skeleton-amount" />
              </div>
            ))}
          </div>
        ) : transactions.length === 0 ? (
          <div className="wallet-empty">
            <span className="wallet-empty-icon" aria-hidden="true">
              <Coins />
            </span>
            <span className="wallet-empty-title">
              {activeFilter === "all" ? "Пока нет операций" : "Нет операций этого типа"}
            </span>
            <span className="wallet-empty-text">
              {activeFilter === "all"
                ? "Здесь появится история переводов, наград и подарков."
                : `В категории «${activeFilterLabel}» пока пусто.`}
            </span>
          </div>
        ) : (
          groupedTransactions.map((group) => (
            <div key={group.key} className="wallet-tx-group">
              <div className="wallet-tx-day">{group.label}</div>
              <div className="wallet-tx-card">
                {group.items.map((tx) => (
                  <TransactionItem
                    key={tx.id}
                    transaction={tx}
                    onSelect={(t) => {
                      setSelectedTx(t);
                      setDetailOpen(true);
                    }}
                  />
                ))}
              </div>
            </div>
          ))
        )}
      </section>

      <WalletReceiveDialog
        open={receiveOpen}
        onOpenChange={setReceiveOpen}
        address={address}
      />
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
