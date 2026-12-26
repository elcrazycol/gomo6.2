import { describe, it, expect } from "vitest";
import { extractHashtags, normalizeTag, parseTopicTags, postTagViews } from "./tags";
import { buildTagSuggestions } from "@/components/editor/tagSuggestions";

const catalog = {
  tags: [
    { id: "1", slug: "meme", name: "meme" },
    { id: "2", slug: "art", name: "art" },
    { id: "3", slug: "news", name: "news" },
  ],
  aliases: [
    { slug: "мемы", name: "мемы", target_id: "1", target_slug: "meme", target_name: "meme" },
  ],
  blocked: ["spam"],
};

describe("tag utils", () => {
  it("normalises variants to one slug", () => {
    expect(normalizeTag("  #Мемы ")).toBe("мемы");
    expect(normalizeTag("Новости_дня")).toBe("новости-дня");
    expect(normalizeTag("ART")).toBe("art");
  });

  it("extracts inline hashtags, dedupes, caps at 5 and ignores URL fragments", () => {
    expect(extractHashtags("смотри #meme #Meme и https://x.com/#news #art")).toEqual(["meme", "art"]);
    expect(extractHashtags("#a #b #c #d #e #f")).toEqual(["a", "b", "c", "d", "e"]);
    expect(extractHashtags("без тегов")).toEqual([]);
    expect(extractHashtags("#meme, #art.")).toEqual(["meme", "art"]);
  });

  it("parses topic_tags out of threads.tags JSON", () => {
    expect(
      parseTopicTags({
        topic_tags: [
          { id: "1", slug: "meme", name: "meme", status: "trusted" },
          { slug: "мой-тег", name: "мой тег", status: "pending" },
        ],
      }),
    ).toHaveLength(2);
    expect(parseTopicTags(null)).toEqual([]);
  });
});

describe("postTagViews", () => {
  it("collects topic, gomosub and legacy tags for the post menu dialog", () => {
    const views = postTagViews({
      content: "games",
      format: "question",
      flag: "night",
      gomosub_tags: ["anime"],
      topic_tags: [
        { slug: "meme", name: "meme", status: "trusted" },
        { slug: "мой-тег", name: "мой тег", status: "pending" },
      ],
    });
    expect(views).toEqual([
      { slug: "meme", label: "#meme", trusted: true, hint: undefined },
      { slug: undefined, label: "#мой тег", trusted: false, hint: "На проверке" },
      { label: "#anime", trusted: false },
      { label: "Игры", trusted: false },
      { label: "Вопрос", trusted: false },
      { label: "Ночной", trusted: false },
    ]);
  });
});

describe("buildTagSuggestions", () => {
  it("suggests trusted tags by prefix, exact match first", () => {
    const items = buildTagSuggestions(catalog, "me");
    expect(items[0]).toMatchObject({ kind: "trusted", slug: "meme" });
  });

  it("offers creating a new grey tag for an unknown word", () => {
    const items = buildTagSuggestions(catalog, "кот");
    expect(items.some((i) => i.kind === "new" && i.slug === "кот")).toBe(true);
  });

  it("replaces an alias with its trusted target", () => {
    const items = buildTagSuggestions(catalog, "мемы");
    expect(items[0]).toMatchObject({
      kind: "alias",
      targetSlug: "meme",
      targetName: "meme",
    });
  });

  it("offers nothing for a blocked tag", () => {
    expect(buildTagSuggestions(catalog, "spam")).toEqual([]);
  });
});
