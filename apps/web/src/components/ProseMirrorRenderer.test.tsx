import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { ProseMirrorRenderer } from "./ProseMirrorRenderer";
import { MediaAttachmentsProvider } from "@/components/editor/media/mediaViewContext";
import type { MediaAttachment } from "@/components/editor/media/mediaSchema";

vi.mock("@/components/WallAttachments", () => ({
  WallAttachments: ({ attachments }: { attachments: MediaAttachment[] }) => (
    <div data-testid="wall-attachments">{attachments.map((att) => att.id).join(",")}</div>
  ),
}));

vi.mock("@/components/EmojiInline", () => ({
  EmojiInline: ({ emojiId }: { emojiId: string }) => <span data-testid="emoji">{emojiId}</span>,
}));

vi.mock("@/components/CensorBlur", () => ({
  CensorBlur: ({ children }: { children: React.ReactNode }) => <span data-testid="spoiler">{children}</span>,
}));

vi.mock("@/components/MentionLink", () => ({
  MentionLink: ({ username }: { username: string }) => <a href={`/u/${username}`}>@{username}</a>,
}));

vi.mock("@/hooks/useTagsCatalog", () => ({
  useTagsCatalog: () => ({
    tags: [
      { id: "1", slug: "meme", name: "meme" },
      { id: "2", slug: "news", name: "news" },
    ],
    aliases: [],
    blocked: [],
  }),
  invalidateTagsCatalog: vi.fn(),
}));

interface TestNode {
  type: string;
  content?: TestNode[];
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
}

const renderDoc = (content: TestNode[]) =>
  render(
    <ProseMirrorRenderer json={{ type: "doc", content } as Parameters<typeof ProseMirrorRenderer>[0]["json"]} />,
  );

describe("ProseMirrorRenderer", () => {
  it("turns trusted inline hashtags into links and leaves pending ones non-clickable", () => {
    renderDoc([
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "#meme",
            marks: [{ type: "hashtag" }],
          },
          { type: "text", text: " и " },
          {
            type: "text",
            text: "#my_new_tag",
            marks: [{ type: "hashtag" }],
          },
        ],
      },
    ]);
    const link = screen.getByText("#meme");
    expect(link.tagName).toBe("A");
    expect(link).toHaveAttribute("href", "/tag/meme");
    const pending = screen.getByText("#my_new_tag");
    expect(pending.tagName).toBe("SPAN");
    expect(pending).toHaveAttribute("title");
  });
  it("renders paragraphs with text", () => {
    renderDoc([
      { type: "paragraph", content: [{ type: "text", text: "ку" }] },
    ]);
    expect(screen.getByText("ку")).toBeInTheDocument();
  });

  it("uses defaultTextAlign for legacy paragraphs without textAlign and honors per-paragraph overrides", () => {
    const { container } = render(
      <ProseMirrorRenderer
        defaultTextAlign="center"
        json={{
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "центр по умолчанию" }] },
            { type: "paragraph", attrs: { textAlign: "left" }, content: [{ type: "text", text: "слева" }] },
            { type: "paragraph", attrs: { textAlign: "right" }, content: [{ type: "text", text: "справа" }] },
            { type: "paragraph", attrs: { textAlign: "justify" }, content: [{ type: "text", text: "неизвестно" }] },
          ],
        } as Parameters<typeof ProseMirrorRenderer>[0]["json"]}
      />,
    );
    const blocks = Array.from(container.querySelectorAll("[class~='mb-2']")) as HTMLElement[];
    expect(blocks).toHaveLength(4);
    expect(blocks[0].style.textAlign).toBe("center");
    expect(blocks[1].style.textAlign).toBe("left");
    expect(blocks[2].style.textAlign).toBe("right");
    // Unknown values fall back to the supplied default (never injected raw).
    expect(blocks[3].style.textAlign).toBe("center");
  });

  it("does not render trailing empty paragraphs (Enter-to-submit leftovers)", () => {
    const { container } = renderDoc([
      { type: "paragraph", content: [{ type: "text", text: "ку" }] },
      { type: "paragraph" },
      { type: "paragraph", content: [{ type: "text", text: "\u200b" }] },
      { type: "paragraph", content: [{ type: "hardBreak" }] },
    ]);
    // Only one paragraph block should exist in the DOM.
    expect(container.querySelectorAll("[class~='mb-2']")).toHaveLength(1);
    expect(container.querySelectorAll("br")).toHaveLength(0);
  });

  it("keeps intentional empty paragraphs in the middle", () => {
    const { container } = renderDoc([
      { type: "paragraph", content: [{ type: "text", text: "первая" }] },
      { type: "paragraph" },
      { type: "paragraph", content: [{ type: "text", text: "третья" }] },
    ]);
    expect(container.querySelectorAll("[class~='mb-2']")).toHaveLength(3);
  });

  it("drops leading empty paragraphs too (blank line above the post)", () => {
    const { container } = renderDoc([
      { type: "paragraph" },
      { type: "paragraph", content: [{ type: "text", text: "ку" }] },
    ]);
    const blocks = container.querySelectorAll("[class~='mb-2']");
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toHaveTextContent("ку");
  });

  it("renders @username inside plain text nodes as a mention link", () => {
    renderDoc([
      { type: "paragraph", content: [{ type: "text", text: "Привет @bob, проверь" }] },
    ]);
    const mention = screen.getByRole("link", { name: "@bob" });
    expect(mention).toHaveAttribute("href", "/u/bob");
    expect(screen.getByText(/Привет/)).toBeInTheDocument();
  });

  it("does not turn emails in text nodes into mentions", () => {
    renderDoc([
      { type: "paragraph", content: [{ type: "text", text: "mail user@example.com" }] },
    ]);
    expect(screen.queryByRole("link", { name: /@/ })).not.toBeInTheDocument();
  });

  it("renders a horizontal rule", () => {
    const { container } = renderDoc([{ type: "horizontalRule" }]);
    expect(container.querySelector("hr")).toBeInTheDocument();
  });

  it("renders a link card as an external link", () => {
    const { container } = renderDoc([
      {
        type: "linkCard",
        attrs: { url: "https://example.com", title: "Example", description: "Desc", image: null, siteName: "example.com" },
      },
    ]);
    const link = container.querySelector("a[href='https://example.com']");
    expect(link).toBeInTheDocument();
    expect(link?.getAttribute("rel")).toContain("noopener");
    expect(link?.textContent).toContain("Example");
  });

  it("renders a youtube embed facade", () => {
    const { container } = renderDoc([{ type: "youtubeEmbed", attrs: { videoId: "dQw4w9WgXcQ" } }]);
    expect(container.querySelector("[data-youtube-embed]")).toBeInTheDocument();
    const thumb = container.querySelector("img")?.getAttribute("src") ?? "";
    expect(thumb).toContain("/api/v1/media/proxy");
    expect(thumb).toContain("i.ytimg.com");
    expect(thumb).toContain("dQw4w9WgXcQ");
  });

  it("renders a spoiler block collapsed and reveals it on click", () => {
    const { container } = renderDoc([
      {
        type: "spoilerBlock",
        attrs: { label: "Спойлер к серии" },
        content: [{ type: "paragraph", content: [{ type: "text", text: "секрет" }] }],
      },
    ]);

    expect(container.querySelector("[data-spoiler-block]")).toBeInTheDocument();
    expect(screen.getByText("Спойлер к серии")).toBeInTheDocument();
    expect(container.querySelector("[data-spoiler-reveal]")?.className).toContain("grid-rows-[0fr]");

    fireEvent.click(screen.getByRole("button"));

    expect(container.querySelector("[data-spoiler-reveal]")?.className).toContain("grid-rows-[1fr]");
  });

  const mediaAttachment: MediaAttachment = {
    id: "att_1",
    url: "u",
    type: "image",
    mime: "image/webp",
    name: "photo",
    size: 1,
  };

  const renderWithMedia = (
    content: TestNode[],
    { inlineMedia = true }: { inlineMedia?: boolean } = {},
  ) =>
    render(
      <MediaAttachmentsProvider value={{ attachments: [mediaAttachment], inlineMedia, galleryKey: "g" }}>
        <ProseMirrorRenderer
          json={{ type: "doc", content } as Parameters<typeof ProseMirrorRenderer>[0]["json"]}
        />
      </MediaAttachmentsProvider>,
    );

  it("dispatches mediaBlock to the media view when inline media is on", () => {
    renderWithMedia([{ type: "mediaBlock", attrs: { attachmentId: "att_1", align: "center", width: 100 } }]);
    expect(screen.getByTestId("wall-attachments")).toHaveTextContent("att_1");
  });

  it("skips mediaBlock when inline media is off (legacy fallback path)", () => {
    const { container } = renderWithMedia(
      [{ type: "mediaBlock", attrs: { attachmentId: "att_1" } }],
      { inlineMedia: false },
    );
    expect(container.querySelector("[data-media-block]")).not.toBeInTheDocument();
  });

  it("drops the transient uploadPlaceholder node", () => {
    const { container } = renderWithMedia([{ type: "uploadPlaceholder", attrs: { uploadId: "u1" } }]);
    expect(container.querySelector("[data-media-block]")).not.toBeInTheDocument();
  });

  it("renders a mediaGroup as a grid of its children", () => {
    const { container } = renderWithMedia([
      {
        type: "mediaGroup",
        content: [
          { type: "mediaBlock", attrs: { attachmentId: "att_1" } },
          { type: "mediaBlock", attrs: { attachmentId: "att_1" } },
        ],
      },
    ]);
    expect(container.querySelector("[data-media-group]")).toBeInTheDocument();
    expect(screen.getAllByTestId("wall-attachments")).toHaveLength(2);
  });

  it("renders a photo carousel as one full-width slide at a time with dots", () => {
    const { container } = renderWithMedia([
      {
        type: "mediaGroup",
        attrs: { layout: "carousel" },
        content: [
          { type: "mediaBlock", attrs: { attachmentId: "att_1", kind: "image" } },
          { type: "mediaBlock", attrs: { attachmentId: "att_1", kind: "image" } },
          { type: "mediaBlock", attrs: { attachmentId: "att_1", kind: "image" } },
        ],
      },
    ]);
    expect(container.querySelector("[data-media-carousel]")).toBeInTheDocument();
    expect(container.querySelectorAll(".media-carousel-slide")).toHaveLength(3);
    expect(container.querySelector(".media-group--carousel")).toBeInTheDocument();
    const dots = screen.getAllByRole("tab");
    expect(dots).toHaveLength(3);
    expect(dots[0]).toHaveAttribute("aria-selected", "true");
    expect(dots[2]).toHaveAttribute("aria-label", "Фото 3 из 3");

    fireEvent.click(dots[2]);
    expect(dots[2]).toHaveAttribute("aria-selected", "true");
    expect(dots[0]).toHaveAttribute("aria-selected", "false");

    const track = container.querySelector(".media-group--carousel") as HTMLElement;
    Object.defineProperty(track, "clientWidth", { value: 300, configurable: true });
    track.scrollLeft = 300;
    fireEvent.scroll(track);
    expect(dots[1]).toHaveAttribute("aria-selected", "true");
  });

  it("does not render carousel dots when there is only one photo", () => {
    const { container } = renderWithMedia([
      {
        type: "mediaGroup",
        attrs: { layout: "carousel" },
        content: [{ type: "mediaBlock", attrs: { attachmentId: "att_1", kind: "image" } }],
      },
    ]);
    expect(container.querySelectorAll(".media-carousel-slide")).toHaveLength(1);
    expect(screen.queryByRole("tablist", { name: "Фото в галерее" })).not.toBeInTheDocument();
  });

  it("renders a compare gallery as a before/after slider for two photos", () => {
    const { container } = renderWithMedia([
      {
        type: "mediaGroup",
        attrs: { layout: "compare" },
        content: [
          { type: "mediaBlock", attrs: { attachmentId: "att_1", kind: "image", aspect: 1.5 } },
          { type: "mediaBlock", attrs: { attachmentId: "att_1", kind: "image", aspect: 1.5 } },
        ],
      },
    ]);
    expect(container.querySelector(".media-group--compare")).toBeInTheDocument();
    expect(container.querySelector("[data-compare-handle]")).toBeInTheDocument();
    expect(screen.getByText("До")).toBeInTheDocument();
    expect(screen.getByText("После")).toBeInTheDocument();
  });

  it("falls back to a grid when compare does not have exactly two photos", () => {
    const { container } = renderWithMedia([
      {
        type: "mediaGroup",
        attrs: { layout: "compare" },
        content: [
          { type: "mediaBlock", attrs: { attachmentId: "att_1", kind: "image" } },
          { type: "mediaBlock", attrs: { attachmentId: "att_1", kind: "image" } },
          { type: "mediaBlock", attrs: { attachmentId: "att_1", kind: "image" } },
        ],
      },
    ]);
    expect(container.querySelector(".media-group--grid")).toBeInTheDocument();
    expect(container.querySelector("[data-compare-handle]")).not.toBeInTheDocument();
  });
});
