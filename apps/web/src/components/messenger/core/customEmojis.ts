const EMOJI_TOKEN_RE = /\[e:([^\]\s]+)\]/g;

/** Extracts distinct custom-emoji ids from a message body (wire text or rich JSON). */
export function extractCustomEmojiIds(content: string | null | undefined): string[] {
  if (!content) return [];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const match of content.matchAll(EMOJI_TOKEN_RE)) {
    const id = match[1];
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

/** Distinct custom-emoji ids across the given messages, in conversation order. */
export function extractCustomEmojiIdsFromMessages(
  messages: ReadonlyArray<{ content?: string | null }>,
): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const message of messages) {
    for (const id of extractCustomEmojiIds(message.content)) {
      if (seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}
