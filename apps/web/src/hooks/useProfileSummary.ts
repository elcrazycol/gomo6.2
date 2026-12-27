import { useEffect, useState } from "react";
import {
  getCachedProfileSummary,
  requestProfileSummary,
  subscribeProfileSummaries,
  type ProfileSummary,
} from "@/utils/profileSummaryLoader";

/**
 * One user's shared profile summary (identity, customization, pass level and
 * — when privacy allows — the drops balance). Refetches whenever the loader
 * cache is invalidated, keeping the previous value painted until the fresh
 * summary lands so nothing blinks away between invalidation and refetch.
 */
export function useProfileSummary(userId: string | undefined): ProfileSummary | null {
  const [summary, setSummary] = useState<ProfileSummary | null>(() =>
    userId ? getCachedProfileSummary(userId) : null,
  );

  useEffect(() => {
    if (!userId) {
      setSummary(null);
      return;
    }
    let alive = true;
    // Never wipe a painted summary when a transient/guest response resolves
    // null — badge visibility (admin mark, pass level) must not blink while a
    // refresh is in flight or fails. Only a real value replaces the old one.
    const apply = (value: ProfileSummary | null) => {
      if (alive && value) setSummary(value);
    };
    const refresh = () => {
      const cached = getCachedProfileSummary(userId);
      if (cached) {
        apply(cached);
        return;
      }
      void requestProfileSummary(userId).then(apply).catch(() => {});
    };
    const initial = getCachedProfileSummary(userId);
    if (initial) {
      apply(initial);
    } else {
      // Different user without cache -> drop the previous user's summary; the
      // same user keeps its painted badges while the invalidation refetches.
      setSummary((prev) => (prev && prev.id === userId ? prev : null));
      void requestProfileSummary(userId).then(apply).catch(() => {});
    }
    const unsubscribe = subscribeProfileSummaries(refresh);
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [userId]);

  return summary;
}
