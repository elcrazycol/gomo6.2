import { formatDistanceToNow } from "date-fns";
import { useDateLocale } from "@/i18n/dateLocale";
import { useTranslation } from "react-i18next";
import { safeDate } from "@/utils/safeDate";
import { useUserRealtimeStatus } from "@/hooks/useRealtimeStatus";

// A user who went offline within the last minute reads as «был(а) только что»
// instead of «был(а) в сети 1 минуту назад» — date-fns rounds 30–90 s up to a
// full minute, which looks wrong the moment the status flips to offline.
const JUST_NOW_MS = 60_000;

interface OnlineStatusProps {
  userId?: string;
  isOnline?: boolean;
  lastSeen?: string | null;
  showText?: boolean;
  className?: string;
  /** Disable the internal presence-room subscription (default true). Lists
   * that already track live status via a bulk hook pass their values through
   * props and set this to false to avoid one subscription per row. */
  realtime?: boolean;
  /** Drop the «был(а)» prefix: «в сети 1 день назад» instead of
   *  «был(а) в сети 1 день назад» (profile header). */
  withoutPrefix?: boolean;
}

export function OnlineStatus({
  userId,
  isOnline: initialIsOnline,
  lastSeen: initialLastSeen,
  showText = true,
  className = "",
  realtime = true,
  withoutPrefix = false
}: OnlineStatusProps) {
  const { t } = useTranslation();
  const dateLocale = useDateLocale();

  // Subscribe to real-time status updates if userId is provided
  const realtimeStatus = useUserRealtimeStatus(userId, realtime);

  // Use real-time status if available, otherwise fall back to props
  const isOnline = realtimeStatus?.is_online ?? initialIsOnline;
  const lastSeen = realtimeStatus?.last_seen ?? initialLastSeen;

  if (isOnline) {
    return (
      <div className={`flex items-center gap-1.5 ${className}`}>
        <div className="w-2 h-2 bg-green-500 rounded-full animate-pulse" />
        {showText && (
          <span className="text-sm text-muted-foreground">{t("time.online")}</span>
        )}
      </div>
    );
  }

  if (lastSeen) {
    try {
      const lastSeenDate = safeDate(lastSeen);
      const justNow = Date.now() - lastSeenDate.getTime() <= JUST_NOW_MS;

      let label: string;
      if (justNow) {
        label = showText ? (withoutPrefix ? t("time.justNow") : t("time.wasOnlineJustNow")) : t("time.justNow");
      } else {
        const timeAgo = formatDistanceToNow(lastSeenDate, {
          addSuffix: true,
          locale: dateLocale,
        });
        label = showText
          ? (withoutPrefix ? t("time.inNetwork", { time: timeAgo }) : t("time.wasOnline", { time: timeAgo }))
          : timeAgo;
      }

      return (
        <span className={`text-sm text-muted-foreground ${className}`}>
          {label}
        </span>
      );
    } catch {
      // Invalid date, don't show anything
      return null;
    }
  }

  return null;
}
