import i18n from "@/i18n";
import { getDateLocale, getIntlLanguage } from "@/i18n/dateLocale";
import { formatRelativeAgo } from "@/utils/relativeTimeShort";

export const formatTime = (dateStr: string | null): string => {
  if (!dateStr) return "";
  return new Intl.DateTimeFormat(getIntlLanguage(), { hour: "2-digit", minute: "2-digit" }).format(new Date(dateStr));
};

/**
 * When a message was read: «Сегодня в 14:32», «Вчера в 23:10» or
 * «12.08 в 10:15». Used by the message action panel.
 */
export const formatReadAt = (dateStr: string | null): string => {
  if (!dateStr) return "";
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return "";
  const time = formatTime(dateStr);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return i18n.t("time.todayAt", { time });
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return i18n.t("time.yesterdayAt", { time });
  const date = new Intl.DateTimeFormat(getIntlLanguage(), { day: "2-digit", month: "2-digit" }).format(d);
  return i18n.t("time.dateAt", { date, time });
};

export const formatConversationDate = (dateStr: string | null): string => {
  if (!dateStr) return "";
  const d = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const diffDays = Math.max(0, Math.floor(diffMs / (1000 * 60 * 60 * 24)));

  if (diffDays === 0) return formatTime(dateStr);
  if (diffDays === 1) return i18n.t("time.yesterdayTitle");
  if (diffDays < 7) return i18n.t("time.daysShortNoSuffix", { count: diffDays });
  return new Intl.DateTimeFormat(getIntlLanguage(), { day: "2-digit", month: "2-digit" }).format(d);
};

/**
 * Presence text for messenger surfaces. Uses the exact same wording,
 * relative-time format and declensions as the profile's PresenceDot tooltip:
 * «В сети» / «5 мин назад» / «Не в сети». presenceHidden keeps the blocked-pair
 * disguise and never reveals the real last-seen.
 */
export const formatPresence = (
  isOnline: boolean | null,
  lastSeenAt: string | null,
  presenceHidden = false,
): string => {
  if (presenceHidden) return i18n.t("time.wasOnlineLongAgo");
  if (isOnline) return i18n.t("presence.online");
  if (!lastSeenAt) return i18n.t("presence.offline");
  const d = new Date(lastSeenAt);
  if (Number.isNaN(d.getTime())) return i18n.t("presence.offline");
  const label = formatRelativeAgo(d);
  return i18n.t("presence.lastSeen", { time: label });
};

export const getInitials = (username: string): string => username.slice(0, 2).toUpperCase();

/** The 2-letter avatar text for a group, with a fallback when it is unnamed. */
export const getGroupInitials = (name: string | null | undefined): string =>
  name ? name.slice(0, 2).toUpperCase() : "ГР";

const USER_COLORS = [
  "text-red-500",
  "text-blue-500",
  "text-green-500",
  "text-yellow-500",
  "text-purple-500",
  "text-pink-500",
  "text-indigo-500",
  "text-teal-500",
];

export const getUserColorClass = (userId: string): string => {
  let hash = 0;
  for (let i = 0; i < userId.length; i++) {
    hash = userId.charCodeAt(i) + ((hash << 5) - hash);
  }
  return USER_COLORS[Math.abs(hash) % USER_COLORS.length];
};
