export const BOT_DROPS_PAYMENT_EVENT = "drops-payment:open";

/** Opens the global bot drops payment confirmation sheet. */
export function openBotDropsPayment(paymentId: string): void {
  if (!paymentId) return;
  window.dispatchEvent(
    new CustomEvent(BOT_DROPS_PAYMENT_EVENT, { detail: { paymentId } }),
  );
}
