import type { ComponentType } from "react";
import { ArrowUpRight, ArrowDownLeft, Gift, Coins } from "lucide-react";
import i18n from "@/i18n";
import { getIntlLanguage } from "@/i18n/dateLocale";
import { CurrencyIcon, type CurrencyKind } from "@/components/CurrencyIcon";
import { formatGemsLabel } from "@/utils/formatGemsLabel";
import { formatDropsLabel } from "@/utils/formatDropsLabel";

export interface TransactionItemData {
  id: string;
  type: string;
  /** Ledger currency: drops is the primary wallet, gems is legacy/paid. */
  currency?: string;
  amount: number;
  balance_after: number;
  description?: string;
  reference_id?: string;
  reference_type?: string;
  blockchain?: string;
  tx_hash?: string;
  created_at: string;
}

interface TransactionItemProps {
  transaction: TransactionItemData;
  onSelect?: (tx: TransactionItemData) => void;
}

interface TxTypeConfig {
  icon?: ComponentType<{ className?: string }>;
  currency?: CurrencyKind;
  color: string;
  label: string;
}

const TYPE_CONFIG: Record<string, TxTypeConfig> = {
  transfer_send: { icon: ArrowUpRight, color: "text-red-400", label: "Отправлено" },
  transfer_receive: { icon: ArrowDownLeft, color: "text-green-400", label: "Получено" },
  purchase: { currency: "gems", color: "text-rose-400", label: "Покупка" },
  gift_send: { icon: Gift, color: "text-purple-400", label: "Подарок" },
  gift_upgrade: { icon: Gift, color: "text-purple-400", label: "Улучшение" },
  quest_reward: { currency: "drops", color: "text-amber-400", label: "Награда за квест" },
  quest_reward_gems: { currency: "gems", color: "text-rose-400", label: "Награда за квест" },
  daily_reward: { currency: "drops", color: "text-amber-400", label: "Награда за дейлик" },
  daily_restore: { currency: "drops", color: "text-muted-foreground", label: "Восстановление серии" },
  pass_reward: { currency: "drops", color: "text-amber-400", label: "Награда за пропуск" },
  pass_chest_reward: { currency: "drops", color: "text-amber-400", label: "Сундук пропуска" },
  quest_clawback: { currency: "drops", color: "text-muted-foreground", label: "Списание наград за квесты" },
  gem_clawback: { currency: "gems", color: "text-muted-foreground", label: "Списание гемов" },
  bot_payment: { currency: "drops", color: "text-amber-400", label: "Оплата боту" },
  bot_payout: { currency: "drops", color: "text-emerald-400", label: "Выплата от бота" },
};

const DROPS_TYPES = new Set([
  "quest_reward",
  "daily_reward",
  "daily_restore",
  "pass_reward",
  "pass_chest_reward",
  "quest_clawback",
  "bot_payment",
  "bot_payout",
]);

export function txCurrency(transaction: Pick<TransactionItemData, "type" | "currency">): CurrencyKind {
  if (transaction.currency === "gems") return "gems";
  if (transaction.currency === "drops") return "drops";
  return DROPS_TYPES.has(transaction.type) ? "drops" : "gems";
}

/** Amount label in the row's own currency. */
export function formatTxAmountLabel(type: string, amount: number, currency?: string): string {
  const kind = currency === "gems" ? "gems" : currency === "drops" ? "drops" : DROPS_TYPES.has(type) ? "drops" : "gems";
  return kind === "drops" ? formatDropsLabel(Math.abs(amount)) : formatGemsLabel(Math.abs(amount));
}

export function formatRelativeTime(dateStr: string): string {
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHour = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHour / 24);

  if (diffMin < 1) return i18n.t("time.justNow");
  if (diffMin < 60) return i18n.t("time.minutesShort", { count: diffMin });
  if (diffHour < 24) return i18n.t("time.hoursShort", { count: diffHour });
  if (diffDay < 7) return i18n.t("time.daysShort", { count: diffDay });
  return date.toLocaleDateString(getIntlLanguage(), { day: "numeric", month: "short" });
}

export function TransactionItem({ transaction, onSelect }: TransactionItemProps) {
  const config: TxTypeConfig = TYPE_CONFIG[transaction.type] || { icon: Coins, color: "text-muted-foreground", label: transaction.type };
  const Icon = config.icon;
  const isPositive = transaction.amount > 0;
  const currency = txCurrency(transaction);
  const showCurrencyIcon = Boolean(config.currency) || transaction.currency != null;
  const unit = formatTxAmountLabel(transaction.type, transaction.amount, transaction.currency);

  return (
    <button
      type="button"
      onClick={() => onSelect?.(transaction)}
      className="wallet-tx-row"
      data-testid="wallet-tx-row"
    >
      <span className={`wallet-tx-icon ${isPositive ? "is-positive" : "is-negative"}`}>
        {showCurrencyIcon ? (
          <CurrencyIcon kind={currency} className="h-[18px] w-[18px]" />
        ) : (
          Icon && <Icon className="h-[18px] w-[18px]" />
        )}
      </span>
      <span className="wallet-tx-main">
        <span className="wallet-tx-title">{config.label}</span>
        <span className="wallet-tx-sub">
          <span>{formatRelativeTime(transaction.created_at)}</span>
          {transaction.description && (
            <>
              <span className="wallet-tx-dot" aria-hidden="true">·</span>
              <span className="wallet-tx-desc">{transaction.description}</span>
            </>
          )}
        </span>
      </span>
      <span className="wallet-tx-side">
        <span className={`wallet-tx-amount ${isPositive ? "is-positive" : "is-negative"}`}>
          {isPositive ? "+" : ""}
          {transaction.amount.toLocaleString("ru-RU")}
        </span>
        <span className="wallet-tx-unit">{unit}</span>
      </span>
    </button>
  );
}
