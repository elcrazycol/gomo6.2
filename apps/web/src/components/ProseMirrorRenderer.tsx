import React from "react";
import { EmojiInline } from "@/components/EmojiInline";
import { CensorBlur } from "@/components/CensorBlur";
import { MentionLink } from "@/components/MentionLink";
import { MediaBlockRenderer } from "@/components/editor/media/MediaBlockView";
import { JustifiedGallery } from "@/components/editor/media/JustifiedGallery";
import { CompareGallery } from "@/components/editor/media/CompareSlider";
import { MediaCarousel } from "@/components/editor/media/MediaCarousel";
import { mediaGroupLayoutClass } from "@/components/editor/media/mediaLayout";
import { isZeroWidthText, toMediaBlockAttrs, toMediaGroupAttrs } from "@/components/editor/media/mediaSchema";
import { LinkCardView } from "@/components/editor/link/LinkCardView";
import { toLinkCardAttrs } from "@/components/editor/link/linkCardSchema";
import { SpoilerBlockView } from "@/components/editor/spoiler/SpoilerBlockView";
import { YouTubeEmbedView } from "@/components/editor/youtube/YouTubeEmbedView";
import { isYouTubeId } from "@/components/editor/youtube/youtubeSchema";
import { splitTextMentions } from "@/utils/mentionParser";
import { useTagsCatalog } from "@/hooks/useTagsCatalog";
import { normalizeTag } from "@/utils/tags";

interface ProsemirrorNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: ProsemirrorNode[];
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
  text?: string;
}

/**
 * Inline #hashtag read-view: trusted dictionary tags become real links to
 * /tag/<slug> (accent colour, stopPropagation so a card's open-on-click does
 * not swallow it); grey/pending or unknown hashtags stay non-clickable and
 * neutral.
 */
const InlineHashtag = ({ text, children }: { text: string; children: React.ReactNode }) => {
  const catalog = useTagsCatalog();
  const raw = text.trim().replace(/^#+/, "");
  const slug = normalizeTag(raw);
  if (!slug) return <span className="font-semibold text-primary">{children}</span>;
  const alias = catalog.aliases.find((a) => a.slug === slug || normalizeTag(a.name) === slug);
  const targetSlug = alias?.target_slug ?? slug;
  const trusted = catalog.tags.some((t) => t.slug === targetSlug);
  if (trusted) {
    return (
      <a
        href={`/tag/${encodeURIComponent(targetSlug)}`}
        onClick={(event) => event.stopPropagation()}
        title={`Все темы с тегом #${alias?.target_name ?? raw}`}
        className="cursor-pointer font-semibold text-primary hover:underline"
      >
        {children}
      </a>
    );
  }
  return (
    <span
      className="cursor-default font-semibold text-muted-foreground"
      title="Тег на проверке — станет кликабельным после одобрения"
    >
      {children}
    </span>
  );
};

const applyInlineMarks = (
  content: React.ReactNode,
  marks: Array<{ type: string; attrs?: Record<string, unknown> }>,
  isMention: boolean,
  rawText: string,
): { element: React.ReactNode; spoiler: boolean } => {
  let element = content;
  let spoiler = false;
  for (const mark of marks) {
    switch (mark.type) {
      case "bold":
        element = <strong>{element}</strong>;
        break;
      case "italic":
        element = <em>{element}</em>;
        break;
      case "underline":
        element = <u>{element}</u>;
        break;
      case "strike":
        element = <s>{element}</s>;
        break;
      case "link":
        if (!isMention) {
          element = (
            <a href={mark.attrs?.href as string || ""} target="_blank" rel="noreferrer" className="text-primary underline">
              {element}
            </a>
          );
        }
        break;
      case "textStyle": {
        const style: React.CSSProperties = {};
        if (mark.attrs?.color) style.color = mark.attrs.color as string;
        if (mark.attrs?.fontSize) style.fontSize = mark.attrs.fontSize as string;
        if (Object.keys(style).length > 0) {
          element = <span style={style}>{element}</span>;
        }
        break;
      }
      case "spoiler":
        spoiler = true;
        break;
      case "hashtag":
        element = isMention ? element : <InlineHashtag text={rawText}>{element}</InlineHashtag>;
        break;
    }
  }
  return { element, spoiler };
};

const renderInline = (node: ProsemirrorNode, key: string): React.ReactNode => {
  if (node.type !== "text" || !node.text) return null;
  // Zero-width placeholders (the empty-editor sentinel) render as nothing so
  // they do not add a text line's leading around media.
  if (isZeroWidthText(node.text)) return null;

  const marks = node.marks || [];
  const segments = splitTextMentions(node.text);
  let hasSpoiler = false;
  const pieces = segments.map((segment, index) => {
    const isMention = segment.type === "mention";
    const base: React.ReactNode = isMention ? (
      <MentionLink username={segment.username || ""} />
    ) : (
      segment.text
    );
    const { element, spoiler } = applyInlineMarks(base, marks, isMention, segment.text || "");
    if (spoiler) hasSpoiler = true;
    return <React.Fragment key={`${key}-${index}`}>{element}</React.Fragment>;
  });

  let element: React.ReactNode =
    pieces.length === 1 ? pieces[0] : <>{pieces}</>;
  if (hasSpoiler) {
    element = <CensorBlur>{element}</CensorBlur>;
  }
  return <React.Fragment key={key}>{element}</React.Fragment>;
};

const isEmptyParagraph = (node: ProsemirrorNode): boolean => {
  if (node.type !== "paragraph") return false;
  const content = node.content || [];
  if (content.length === 0) return true;
  // Mirrors isEmptyProsemirrorNode: whitespace text and hard breaks count as
  // empty, so trailing paragraph leftovers are dropped consistently. Note:
  // String#trim does NOT remove \u200b (zero-width space is a Cf format char),
  // hence the explicit equality check.
  return content.every(
    (child) =>
      child.type === "hardBreak" ||
      (child.type === "text" &&
        (!child.text || child.text.trim().length === 0 || child.text === "\u200b")),
  );
};

type TextAlignValue = "left" | "center" | "right";

const normalizeTextAlign = (value: unknown): TextAlignValue | null =>
  value === "left" || value === "center" || value === "right" ? value : null;

const renderNode = (
  node: ProsemirrorNode,
  key: string,
  defaultTextAlign: TextAlignValue = "left",
): React.ReactNode => {
  if (node.type === "text") {
    return renderInline(node, key);
  }

  if (node.type === "hardBreak") {
    return <br key={key} />;
  }

  if (node.type === "customEmoji") {
    return <EmojiInline key={key} emojiId={node.attrs?.emojiId as string} />;
  }

  if (node.type === "mention") {
    const attrs = (node.attrs || {}) as { label?: string; id?: string };
    return <MentionLink key={key} username={attrs.label || attrs.id || ""} />;
  }

  const children = (node.content || [])
    .map((child, index) => renderNode(child, `${key}-${index}`, defaultTextAlign))
    .filter(Boolean);

  switch (node.type) {
    case "doc": {
      // Drop leading AND trailing empty paragraphs: media inserted after an
      // Enter leaves a blank line that renders as a whole empty row above or
      // below the post (the "one line gap").
      const nodes = node.content || [];
      let start = 0;
      let end = nodes.length;
      while (start < end && isEmptyParagraph(nodes[start])) start++;
      while (end > start && isEmptyParagraph(nodes[end - 1])) end--;
      return <>{nodes.slice(start, end).map((child, index) => renderNode(child, `${key}-${index}`, defaultTextAlign))}</>;
    }
    case "paragraph": {
      // A paragraph that is nothing but media should not add the text line's
      // leading: an inline-block image taller than the line box otherwise gets
      // an extra gap above and below it.
      const content = node.content || [];
      const mediaOnly =
        content.length > 0 &&
        content.every(
          (child) =>
            child.type === "mediaBlock" ||
            child.type === "mediaGroup" ||
            (child.type === "text" && isZeroWidthText(child.text)),
        );
      const align = normalizeTextAlign(node.attrs?.textAlign) ?? defaultTextAlign;
      return (
        <div
          key={key}
          className={mediaOnly ? "leading-none" : "mb-2"}
          style={{ textAlign: align }}
        >
          {children.length > 0 ? children : <br />}
        </div>
      );
    }
    case "mediaBlock":
      return <MediaBlockRenderer key={key} attrs={toMediaBlockAttrs(node.attrs)} />;
    case "mediaGroup": {
      const groupAttrs = toMediaGroupAttrs(node.attrs);
      const items = node.content || [];
      if (groupAttrs.layout === "justified") {
        const aspects = items.map((child) => {
          const aspect = Number(child.attrs?.aspect);
          return Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
        });
        return (
          <JustifiedGallery
            key={key}
            aspects={aspects}
            renderItem={(index) => renderNode(items[index], `${key}-${index}`, defaultTextAlign)}
          />
        );
      }
      // "Compare" is a before/after slider for exactly two photos; anything
      // else falls back to a plain grid so the post never shows a broken frame.
      if (groupAttrs.layout === "compare") {
        const twoImages =
          items.length === 2 && items.every((child) => (child.attrs?.kind ?? "image") === "image");
        if (twoImages) {
          const aspect = Number(items[0].attrs?.aspect);
          return (
            <CompareGallery key={key} aspectRatio={Number.isFinite(aspect) && aspect > 0 ? aspect : null}>
              {children}
            </CompareGallery>
          );
        }
      }
      if (groupAttrs.layout === "carousel") {
        return <MediaCarousel key={key}>{children}</MediaCarousel>;
      }
      const layoutClass =
        groupAttrs.layout === "compare" ? mediaGroupLayoutClass("grid") : mediaGroupLayoutClass(groupAttrs.layout);
      return (
        <div key={key} data-media-group="true" className={layoutClass}>
          {children}
        </div>
      );
    }
    case "uploadPlaceholder":
      // Transient editor-only node: never persisted, nothing to render.
      return null;
    case "horizontalRule":
      return <hr key={key} className="my-3 border-0 border-t border-border/60" />;
    case "linkCard":
      return <LinkCardView key={key} attrs={toLinkCardAttrs(node.attrs)} />;
    case "spoilerBlock":
      return (
        <SpoilerBlockView key={key} label={node.attrs?.label}>
          {children}
        </SpoilerBlockView>
      );
    case "youtubeEmbed": {
      const videoId = node.attrs?.videoId;
      return isYouTubeId(videoId) ? <YouTubeEmbedView key={key} videoId={videoId} /> : null;
    }
    default:
      return <React.Fragment key={key}>{children}</React.Fragment>;
  }
};

interface ProseMirrorRendererProps {
  json: ProsemirrorNode;
  /** Paragraphs without an explicit textAlign attr use this (profile bio: center). */
  defaultTextAlign?: TextAlignValue;
}

export const ProseMirrorRenderer = ({ json, defaultTextAlign = "left" }: ProseMirrorRendererProps) => {
  return <>{renderNode(json, "root", defaultTextAlign)}</>;
};
