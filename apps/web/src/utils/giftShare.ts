/** Public client route + absolute URL for a single received gift. */
export const giftPath = (giftRecordId: string): string =>
  `/gift/${encodeURIComponent(giftRecordId)}`;

export const giftShareUrl = (giftRecordId: string): string => {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  return `${origin}${giftPath(giftRecordId)}`;
};

export const giftShareTitle = (giftName?: string | null): string => {
  const name = (giftName ?? "").trim();
  if (!name || name.toLowerCase() === "podarok") return "Подарок";
  return `Подарок «${name}»`;
};
