export const BOT_DROPS_PAYMENT_EVENT = "drops-payment:open";

/** Opens the global bot drops payment confirmation sheet. */
export function openBotDropsPayment(paymentId: string): void {
  if (!paymentId) return;
  window.dispatchEvent(
    new CustomEvent(BOT_DROPS_PAYMENT_EVENT, { detail: { paymentId } }),
  );
}

export const BOT_DROPS_PAYMENT_RESULT_EVENT = "drops-payment:result";

export type BotDropsPaymentOutcome = "paid" | "cancelled" | "failed";

export interface BotDropsPaymentResultDetail {
  paymentId: string;
  status: BotDropsPaymentOutcome;
  paymentStatus?: string;
}

/** Broadcasts the outcome of a bot drops payment sheet for hosts (Web Apps). */
export function notifyBotDropsPaymentResult(detail: BotDropsPaymentResultDetail): void {
  if (!detail.paymentId) return;
  window.dispatchEvent(new CustomEvent<BotDropsPaymentResultDetail>(BOT_DROPS_PAYMENT_RESULT_EVENT, { detail }));
}
