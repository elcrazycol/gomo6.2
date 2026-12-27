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
  // Keep the user id next to its summary: when the prop switches to another
  // user, the render immediately uses THAT user's cached row (or null) instead
  // of painting the previous user's name/badges/level for a frame.
  const [state, setState] = useState<{ userId: string | undefined; summary: ProfileSummary | null }>(() => ({
    userId,
    summary: userId ? getCachedProfileSummary(userId) : null,
  }));

  let active = state;
  if (state.userId !== userId) {
    active = { userId, summary: userId ? getCachedProfileSummary(userId) : null };
    setState(active);
  }

  useEffect(() => {
    if (!userId) return;
    let alive = true;
    // Never wipe a painted summary when a transient/guest response resolves
    // null — badge visibility (admin mark, pass level) must not blink while a
    // refresh is in flight or fails. Only a real value replaces the old one.
    const apply = (value: ProfileSummary | null) => {
      if (!alive || !value) return;
      setState((prev) => {
        if (prev.userId !== userId) return prev;
        if (prev.summary === value) return prev;
        return { userId, summary: value };
      });
    };
    const refresh = () => {
      if (!alive) return;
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
      setState((prev) =>
        prev.userId === userId ? prev : { userId, summary: null },
      );
      void requestProfileSummary(userId).then(apply).catch(() => {});
    }
    const unsubscribe = subscribeProfileSummaries(refresh);
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [userId]);

  return active.summary;
}
