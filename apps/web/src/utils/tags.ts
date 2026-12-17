// Topic tag helpers shared by the composer, post cards and the tag feed.
//
// Normalisation mirrors internal/tags.Normalize on the backend: lowercase,
// ё → е, every run of non letter/digit characters becomes one hyphen, trimmed,
// capped at 32 characters. Keeping both sides identical means what the
// composer treats as "the same tag" is exactly what the server resolves.

export interface TopicTag {
  id?: string;
  slug: string;
  name: string;
  status: "trusted" | "pending" | "alias" | "rejected" | string;
}

export interface TrustedTag {
  id: string;
  slug: string;
  name: string;
}

export interface TagAlias {
  slug: string;
  name: string;
  target_id: string;
  target_slug: string;
  target_name: string;
}

export interface TagsCatalog {
  tags: TrustedTag[];
  aliases: TagAlias[];
  blocked: string[];
}

/** A tag picked in the composer: trusted (coloured) vs grey (pending review). */
export interface SelectedTag {
  slug: string;
  name: string;
  trusted: boolean;
}

export const EMPTY_TAGS_CATALOG: TagsCatalog = { tags: [], aliases: [], blocked: [] };

export const normalizeTag = (raw: string): string => {
  let s = raw.trim();
  while (s.startsWith("#")) s = s.trim().slice(1);
  s = s.toLowerCase().replace(/ё/g, "е");
  const chars = Array.from(s);
  let out = "";
  let lastDash = false;
  let count = 0;
  for (const ch of chars) {
    if (/[\p{L}\p{N}]/u.test(ch)) {
      if (count >= 32) break;
      out += ch;
      count++;
      lastDash = false;
    } else if (!lastDash && count > 0) {
      out += "-";
      lastDash = true;
    }
  }
  return out.replace(/-+$/, "");
};

export const displayTag = (raw: string): string => {
  let s = raw.trim();
  while (s.startsWith("#")) s = s.trim().slice(1);
  s = s.replace(/\s+/g, " ").trim();
  return Array.from(s).slice(0, 40).join("").trim();
};

/** Extract topic tags out of the legacy threads.tags JSONB object. */
export const parseTopicTags = (tags: unknown): TopicTag[] => {
  if (!tags || typeof tags !== "object") return [];
  const raw = (tags as { topic_tags?: unknown }).topic_tags;
  if (!Array.isArray(raw)) return [];
  const out: TopicTag[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const candidate = item as Partial<TopicTag>;
    if (typeof candidate.slug !== "string" || typeof candidate.name !== "string") continue;
    out.push({
      id: typeof candidate.id === "string" ? candidate.id : undefined,
      slug: candidate.slug,
      name: candidate.name,
      status: typeof candidate.status === "string" ? candidate.status : "pending",
    });
  }
  return out;
};
