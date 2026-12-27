import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ArrowLeft, ChevronRight, Loader2, Search, X } from "lucide-react";
import { toast } from "sonner";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { UserAvatar } from "@/components/UserAvatar";
import { CurrencyIcon } from "@/components/CurrencyIcon";
import { api } from "@/integrations/api/compat";
import { springFor } from "@/lib/motion";
import { formatDropsLabel } from "@/utils/formatDropsLabel";
import "./TransferDialog.css";

interface TransferDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentBalance: number;
  onSuccess: () => void;
}

interface UserSearchResult {
  id: string;
  username: string;
  display_name?: string;
  avatar_url?: string;
  wallet_address: string;
}

type Step = "recipient" | "amount";

function transferErrorMessage(raw: string | undefined): string {
  const message = raw ?? "";
  if (/insufficient/i.test(message)) return "Недостаточно дропсов";
  if (/yourself/i.test(message)) return "Нельзя перевести самому себе";
  if (/limit reached/i.test(message)) return "Слишком часто — попробуйте позже";
  if (/user not found/i.test(message)) return "Пользователь не найден";
  if (/unauth|token|session/i.test(message)) return "Войдите, чтобы отправить дропсы";
  return message && message.length < 90 ? message : "Не удалось перевести дропсы";
}

/**
 * Minimal two-step send flow:
 *   1. choose recipient (search by @username or wallet code);
 *   2. centred amount entry and send.
 */
export function TransferDialog({ open, onOpenChange, currentBalance, onSuccess }: TransferDialogProps) {
  const reduceMotion = useReducedMotion();
  const [step, setStep] = useState<Step>("recipient");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<UserSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [selectedUser, setSelectedUser] = useState<UserSearchResult | null>(null);
  const [amountText, setAmountText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const amountInputRef = useRef<HTMLInputElement>(null);

  const amount = Number.parseInt(amountText || "0", 10) || 0;
  const tooMuch = amount > currentBalance;
  const canSend = Boolean(selectedUser) && amount >= 1 && !tooMuch && !sending;

  const resetAll = useCallback(() => {
    setStep("recipient");
    setSearchQuery("");
    setSearchResults([]);
    setSearching(false);
    setSearched(false);
    setSelectedUser(null);
    setAmountText("");
    setSending(false);
    setError(null);
  }, []);

  const handleClose = (nextOpen: boolean) => {
    if (!nextOpen) resetAll();
    onOpenChange(nextOpen);
  };

  // Debounced recipient search (username or wallet code) — only on step 1.
  useEffect(() => {
    if (!open || step !== "recipient") return;
    const query = searchQuery.trim().replace(/^@+/, "");
    if (!query) {
      setSearchResults([]);
      setSearching(false);
      setSearched(false);
      return;
    }
    const controller = new AbortController();
    setSearching(true);
    setSearched(false);
    const timer = window.setTimeout(async () => {
      try {
        const session = await api.auth.getSession();
        const token = session.data.session?.access_token;
        if (!token) {
          if (!controller.signal.aborted) {
            setSearchResults([]);
            setSearched(true);
            setSearching(false);
          }
          return;
        }
        const res = await fetch(
          `/api/v1/drops/users/search?q=${encodeURIComponent(query)}`,
          {
            headers: { Authorization: `Bearer ${token}` },
            signal: controller.signal,
          },
        );
        const data = await res.json();
        if (controller.signal.aborted) return;
        setSearchResults(data.success && Array.isArray(data.data) ? data.data : []);
        setSearched(true);
        setSearching(false);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (!controller.signal.aborted) {
          setSearchResults([]);
          setSearched(true);
          setSearching(false);
        }
      }
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [searchQuery, open, step]);

  // Focus the active step's input when it appears.
  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => {
      if (step === "recipient") searchInputRef.current?.focus();
      else amountInputRef.current?.focus();
    }, 40);
    return () => window.clearTimeout(id);
  }, [open, step]);

  const chooseRecipient = (user: UserSearchResult) => {
    setSelectedUser(user);
    setAmountText("");
    setError(null);
    setStep("amount");
  };

  const goBack = () => {
    setError(null);
    setStep("recipient");
  };

  const handleAmountChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const digits = event.target.value
      .replace(/\D+/g, "")
      .replace(/^0+(?=\d)/, "")
      .slice(0, 9);
    setAmountText(digits);
    if (error) setError(null);
  };

  const handleSend = async () => {
    if (!selectedUser || sending) return;
    if (amount < 1) {
      setError("Введите сумму");
      amountInputRef.current?.focus();
      return;
    }
    if (tooMuch) {
      setError("Недостаточно дропсов");
      return;
    }
    setSending(true);
    setError(null);
    try {
      const session = await api.auth.getSession();
      const token = session.data.session?.access_token;
      if (!token) {
        const message = "Войдите, чтобы отправить дропсы";
        setError(message);
        toast.error(message);
        return;
      }
      const res = await fetch("/api/v1/drops/transfer", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          recipient_username: selectedUser.username,
          amount,
        }),
      });
      const data = await res.json();
      if (data.success) {
        const recipient = data.data?.recipient_username || selectedUser.username;
        toast.success(`Отправлено ${amount} ${formatDropsLabel(amount)} @${recipient}`);
        handleClose(false);
        onSuccess();
        return;
      }
      const message = transferErrorMessage(data.error);
      setError(message);
      toast.error(message);
    } catch {
      setError("Ошибка сети");
      toast.error("Ошибка сети");
    } finally {
      setSending(false);
    }
  };

  const stepTransition = reduceMotion
    ? { duration: 0 }
    : {
        ...springFor("snappy", reduceMotion),
        opacity: { duration: 0.16, ease: [0.4, 0, 0.2, 1] },
      };
  const stepExit = reduceMotion
    ? { opacity: 0 }
    : {
        opacity: 0,
        transition: { duration: 0.12, ease: [0.4, 0, 0.2, 1] as const },
      };
  const queryActive = searchQuery.trim().length > 0;

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="transfer-dialog w-[calc(100%-32px)] max-w-[400px] gap-0 overflow-hidden rounded-3xl p-0">
        <AnimatePresence mode="wait" initial={false}>
          {step === "recipient" ? (
            <motion.div
              key="recipient"
              className="transfer-step"
              initial={reduceMotion ? false : { opacity: 0, x: -18 }}
              animate={{ opacity: 1, x: 0 }}
              exit={stepExit}
              transition={stepTransition}
            >
              <DialogHeader className="transfer-head">
                <DialogTitle className="transfer-title">Кому отправить</DialogTitle>
              </DialogHeader>

              <div className="transfer-body">
                <div className="transfer-search">
                  <Search className="transfer-search-icon" aria-hidden="true" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    className="transfer-search-input"
                    placeholder="@username или код кошелька"
                    aria-label="Поиск получателя"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && searchResults.length > 0) {
                        event.preventDefault();
                        chooseRecipient(searchResults[0]);
                      }
                    }}
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                  />
                  {queryActive && (
                    <button
                      type="button"
                      className="transfer-search-clear"
                      aria-label="Очистить поиск"
                      onClick={() => {
                        setSearchQuery("");
                        searchInputRef.current?.focus();
                      }}
                    >
                      <X aria-hidden="true" />
                    </button>
                  )}
                </div>

                <div className="transfer-results" aria-live="polite">
                  {searching ? (
                    <div className="transfer-results-skeleton" aria-label="Поиск получателей">
                      {[0, 1, 2].map((i) => (
                        <div key={i} className="transfer-result-skeleton" aria-hidden="true">
                          <span className="transfer-skeleton-avatar" />
                          <span className="transfer-skeleton-lines">
                            <span className="transfer-skeleton-line is-name" />
                            <span className="transfer-skeleton-line is-sub" />
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : !queryActive ? (
                    <div className="transfer-placeholder">
                      <span className="transfer-placeholder-icon" aria-hidden="true">
                        <Search />
                      </span>
                      <span className="transfer-placeholder-title">Найдите получателя</span>
                      <span className="transfer-placeholder-text">
                        Введите @имя или код кошелька GM6-XXXX-XXXX
                      </span>
                    </div>
                  ) : searched && searchResults.length === 0 ? (
                    <div className="transfer-placeholder">
                      <span className="transfer-placeholder-icon" aria-hidden="true">
                        <Search />
                      </span>
                      <span className="transfer-placeholder-title">Никого не нашли</span>
                      <span className="transfer-placeholder-text">
                        Проверьте @имя или код кошелька и попробуйте ещё раз
                      </span>
                    </div>
                  ) : (
                    <div className="transfer-result-list">
                      {searchResults.map((user) => {
                        const displayName = user.display_name?.trim() || `@${user.username}`;
                        return (
                          <button
                            key={user.id}
                            type="button"
                            className="transfer-result"
                            onClick={() => chooseRecipient(user)}
                          >
                            <span className="transfer-result-avatar">
                              <UserAvatar
                                src={user.avatar_url}
                                userId={user.id}
                                alt={displayName}
                                className="h-full w-full"
                              />
                            </span>
                            <span className="transfer-result-main">
                              <span className="transfer-result-name">{displayName}</span>
                              <span className="transfer-result-sub">
                                @{user.username}
                                {user.wallet_address ? ` · ${user.wallet_address}` : ""}
                              </span>
                            </span>
                            <ChevronRight className="transfer-result-chevron" aria-hidden="true" />
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </motion.div>
          ) : (
            <motion.div
              key="amount"
              className="transfer-step"
              initial={reduceMotion ? false : { opacity: 0, x: 18 }}
              animate={{ opacity: 1, x: 0 }}
              exit={stepExit}
              transition={stepTransition}
            >
              <DialogHeader className="transfer-head transfer-head--amount">
                <button
                  type="button"
                  className="transfer-back"
                  aria-label="Назад к выбору получателя"
                  onClick={goBack}
                >
                  <ArrowLeft aria-hidden="true" />
                </button>
                <DialogTitle className="transfer-title">Отправить</DialogTitle>
              </DialogHeader>

              <div className="transfer-amount-body">
                {selectedUser && (
                  <div className="transfer-recipient">
                    <span className="transfer-recipient-avatar">
                      <UserAvatar
                        src={selectedUser.avatar_url}
                        userId={selectedUser.id}
                        alt={selectedUser.display_name?.trim() || selectedUser.username}
                        className="h-full w-full"
                      />
                    </span>
                    <span className="transfer-recipient-name">
                      {selectedUser.display_name?.trim() || `@${selectedUser.username}`}
                    </span>
                    <span className="transfer-recipient-username">@{selectedUser.username}</span>
                  </div>
                )}

                <div className={`transfer-amount-field${tooMuch ? " has-error" : ""}`}>
                  <input
                    ref={amountInputRef}
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    autoComplete="off"
                    className="transfer-amount-input"
                    placeholder="0"
                    aria-label="Сумма перевода"
                    value={amountText}
                    onChange={handleAmountChange}
                    disabled={sending}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void handleSend();
                      }
                    }}
                  />
                  <span className="transfer-amount-unit">
                    <CurrencyIcon kind="drops" className="transfer-amount-coin" />
                    {formatDropsLabel(amount || 0)}
                  </span>
                </div>

                <span className="transfer-available">
                  Доступно: {currentBalance.toLocaleString("ru-RU")} {formatDropsLabel(currentBalance)}
                </span>

                {(error || tooMuch) && (
                  <p className="transfer-error" role="alert">
                    {error || "Недостаточно дропсов"}
                  </p>
                )}

                <button
                  type="button"
                  className="transfer-submit"
                  onClick={() => void handleSend()}
                  disabled={!canSend}
                >
                  {sending ? (
                    <>
                      <Loader2 className="transfer-submit-spinner" aria-hidden="true" />
                      Отправляем…
                    </>
                  ) : (
                    "Отправить"
                  )}
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </DialogContent>
    </Dialog>
  );
}
