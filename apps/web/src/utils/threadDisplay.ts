/** Shared helpers for title-less posts. New threads have no separate title;
 *  older ones may still carry one, so every surface treats it as optional. */

interface TitleSource {
  title?: string | null;
  content?: string | null;
}

const squash = (value?: string | null): string =>
  (value ?? "").replace(/\s+/g, " ").trim();

/** The old title, or empty when the post was created title-less. */
export const threadTitle = (thread: TitleSource): string => squash(thread.title);

/**
 * One-line label for dense lists / link cards: legacy title when present,
 * otherwise the first ~90 characters of the body, otherwise the fallback.
 */
export const threadDisplayLabel = (
  thread: TitleSource,
  fallback = "Без названия",
  maxChars = 90,
): string => {
  const title = threadTitle(thread);
  if (title) return title;
  const body = squash(thread.content);
  if (!body) return fallback;
  const chars = Array.from(body);
  if (chars.length <= maxChars) return body;
  return `${chars.slice(0, maxChars).join("").trimEnd()}…`;
};
