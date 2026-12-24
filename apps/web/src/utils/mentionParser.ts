/**
 * Splits plain text into text and @username mention segments.
 *
 * Usernames are 3–50 Latin letters, digits or underscores (bots may be up to
 * 50 chars and commonly contain `_`, e.g. `@demo_echo_bot`).
 * A match is rejected when the `@` is preceded by an email/local-part
 * character (so `user@example.com` never turns into a mention) or by another
 * `@`, and trailing punctuation (`,`, `.`, `!`) stays in the text segment.
 */
export interface MentionTextSegment {
  type: "text" | "mention";
  text: string;
  username?: string;
}

const MENTION_RE = /@([A-Za-z0-9_]{3,50})(?![A-Za-z0-9_])/g;
const DISALLOWED_PREFIX = /[A-Za-z0-9_.%+@-]/;

export const splitTextMentions = (text: string): MentionTextSegment[] => {
  if (!text || !text.includes("@")) return [{ type: "text", text }];

  const segments: MentionTextSegment[] = [];
  let cursor = 0;
  MENTION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MENTION_RE.exec(text)) !== null) {
    const start = match.index;
    if (start > 0 && DISALLOWED_PREFIX.test(text[start - 1])) continue;
    if (start > cursor) {
      segments.push({ type: "text", text: text.slice(cursor, start) });
    }
    segments.push({
      type: "mention",
      text: match[0],
      username: match[1],
    });
    cursor = start + match[0].length;
  }
  if (cursor === 0) return [{ type: "text", text }];
  if (cursor < text.length) {
    segments.push({ type: "text", text: text.slice(cursor) });
  }
  return segments;
};
