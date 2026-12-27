import type { ProfileCustomization } from "@/utils/profileCustomization";
import { getCachedProfileSummary } from "@/utils/profileSummaryLoader";
import { useProfileSummary } from "@/hooks/useProfileSummary";

/**
 * A user's profile customization (nickname CSS, badge text/CSS), kept in sync
 * with edits made in the Profile Studio.
 *
 * Derived from the shared profile-summary hook: the value is seeded
 * synchronously from the cache (so a styled nickname never paints unstyled for
 * the first frame), retains the last painted customization while an
 * invalidation refetches, and only clears when the server actually returns a
 * summary without customization (not on a transient failure). Scoped
 * invalidations for other users are already ignored by the loader.
 */
export function useProfileCustomization(
  userId: string | null | undefined,
  enabled = true,
): ProfileCustomization | null {
  const activeUserId = enabled && userId ? userId : undefined;
  const summary = useProfileSummary(activeUserId);
  // Fallback sync read for the very first render (useProfileSummary already
  // seeds from cache; kept explicit so the hook is obviously synchronous).
  if (!summary && activeUserId) {
    const cached = getCachedProfileSummary(activeUserId);
    return (cached?.customization as ProfileCustomization | null) ?? null;
  }
  return (summary?.customization as ProfileCustomization | null) ?? null;
}
