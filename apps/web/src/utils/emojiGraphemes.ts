const emojiSequence = /^(?:\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*|\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3)$/u;

/** Split user-entered emoji into grapheme clusters without breaking ZWJ,
 * variation-selector, or skin-tone sequences. Intl.Segmenter is preferred;
 * the fallback keeps common emoji sequences intact in older browsers. */
export function splitEmojiGraphemes(value: string): string[] {
  const input = value.trim();
  if (!input) return [];

  const IntlWithSegmenter = Intl as typeof Intl & {
    Segmenter?: new (locales?: string[], options?: { granularity: 'grapheme' }) => {
      segment: (text: string) => Iterable<{ segment: string }>;
    };
  };
  if (IntlWithSegmenter.Segmenter) {
    return Array.from(new IntlWithSegmenter.Segmenter(undefined, { granularity: 'grapheme' }).segment(input), ({ segment }) => segment);
  }

  const graphemeRegex = /(?:\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*)|\r?\n|./gu;
  return Array.from(input.matchAll(graphemeRegex), (match) => match[0]);
}

export function normalizeEmojiTriggers(value: string): string[] {
  return splitEmojiGraphemes(value)
    .filter((trigger) => emojiSequence.test(trigger) || /\p{Regional_Indicator}{2}/u.test(trigger))
    .slice(0, 3);
}

export function isEmojiSequence(value: string): boolean {
  return emojiSequence.test(value);
}

// ── Grapheme-aware deletion helpers (mobile backspace) ─────────────────────
// ProseMirror's Android fallback deletes one UTF-16 code unit (`pos - 1`)
// when the soft keyboard deletion produced no DOM mutation, so an ordinary
// emoji (surrogate pair / variation selector / ZWJ sequence / flag) needs
// 2–10 backspaces and leaves broken halves behind. These helpers find the
// whole grapheme cluster directly before/after the caret so the editor can
// remove it in one transaction.

type GraphemeSegmenterCtor = new (
  locales?: string[],
  options?: { granularity: "grapheme" },
) => { segment: (text: string) => Iterable<{ segment: string }> };

let graphemeSegmenter: InstanceType<GraphemeSegmenterCtor> | null | undefined;
function getGraphemeSegmenter(): InstanceType<GraphemeSegmenterCtor> | null {
  if (graphemeSegmenter !== undefined) return graphemeSegmenter;
  const Ctor = (Intl as unknown as { Segmenter?: GraphemeSegmenterCtor }).Segmenter;
  graphemeSegmenter = Ctor ? new Ctor(undefined, { granularity: "grapheme" }) : null;
  return graphemeSegmenter;
}

const FALLBACK_GRAPHEME =
  /(?:\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*|\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|[\s\S])/gu;

/** The last grapheme cluster of `text` (empty string when blank). */
export function lastGrapheme(text: string): string {
  if (!text) return "";
  const segmenter = getGraphemeSegmenter();
  if (segmenter) {
    let last = "";
    for (const { segment } of segmenter.segment(text)) last = segment;
    return last;
  }
  let last = "";
  for (const match of text.matchAll(FALLBACK_GRAPHEME)) last = match[0];
  return last;
}

/** The first grapheme cluster of `text` (empty string when blank). */
export function firstGrapheme(text: string): string {
  if (!text) return "";
  const segmenter = getGraphemeSegmenter();
  if (segmenter) {
    for (const { segment } of segmenter.segment(text)) return segment;
    return "";
  }
  for (const match of text.matchAll(FALLBACK_GRAPHEME)) return match[0];
  return "";
}

const emojiGraphemeRe = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u;

/**
 * True when a single backspace should delete the whole cluster instead of a
 * UTF-16 code unit: any emoji (including BMP pictographs), a surrogate pair,
 * or a multi-codepoint grapheme (variation selector, skin tone, ZWJ, flags,
 * combining marks). Plain ASCII/ BMP letters stay on the native path.
 */
export function isComplexGrapheme(grapheme: string): boolean {
  if (!grapheme) return false;
  return grapheme.length > 1 || emojiGraphemeRe.test(grapheme);
}
