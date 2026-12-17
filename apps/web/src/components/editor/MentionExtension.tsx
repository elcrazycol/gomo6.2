import React, { useEffect, useRef } from "react";
import Mention from "@tiptap/extension-mention";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { UserAvatar } from "@/components/UserAvatar";
import { useMentionProfile } from "@/utils/mentionProfiles";

/**
 * In-editor rendering of a mention node: the same compact chip (privacy-
 * resolved avatar + @username) the read view shows, so selecting a user from
 * the autocomplete visibly turns the typed text into a mention immediately.
 *
 * The chip is not a navigation link while editing (losing an unfinished draft
 * on click would be hostile); the published post renders the real clickable
 * MentionLink. Pointer events snap the caret before/after the inline atom, the
 * same guard CustomEmojiNode uses so typing keeps working around the chip.
 */
const MentionNodeView = ({ node, editor, getPos }: NodeViewProps) => {
  const wrapperRef = useRef<HTMLElement | null>(null);
  const rawLabel = typeof node.attrs.label === "string" ? node.attrs.label : "";
  const rawId = typeof node.attrs.id === "string" ? node.attrs.id : "";
  const handle = (rawLabel || rawId).trim().replace(/^@+/, "");
  const { profile, loaded } = useMentionProfile(handle);

  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;

    const placeCaret = (event: MouseEvent) => {
      if (event.button !== 0 || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
      let pos: number;
      try {
        pos = getPos();
      } catch {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const rect = el.getBoundingClientRect();
      const target = event.clientX < rect.left + rect.width / 2 ? pos : pos + node.nodeSize;
      editor.chain().focus().setTextSelection(target).run();
    };
    const swallowClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      event.stopPropagation();
    };

    el.addEventListener("mousedown", placeCaret);
    el.addEventListener("click", swallowClick);
    return () => {
      el.removeEventListener("mousedown", placeCaret);
      el.removeEventListener("click", swallowClick);
    };
  }, [editor, getPos, node.nodeSize]);

  const known = loaded && profile && !profile.hidden;
  const username = known ? profile.username : handle;
  const hasAvatar = Boolean(known && profile.avatar_url);

  return (
    <NodeViewWrapper
      ref={wrapperRef}
      as="span"
      className={`mention-node inline max-w-full align-baseline font-medium ${
        known
          ? "text-primary"
          : loaded
            ? "text-muted-foreground"
            : "text-primary/80"
      }`}
      contentEditable={false}
      data-type="mention"
      data-id={rawId || undefined}
      data-label={rawLabel || undefined}
    >
      {hasAvatar && (
        <span
          className="inline-block shrink-0 overflow-hidden rounded-full"
          style={{ width: 20, height: 20, marginLeft: "0.32em", marginRight: 1, verticalAlign: "-0.45em" }}
        >
          <UserAvatar
            src={profile.avatar_url}
            userId={profile.id}
            alt={`${profile.username} avatar`}
            className="h-full w-full text-[10px]"
          />
        </span>
      )}
      <span>@{username}</span>
    </NodeViewWrapper>
  );
};

export const MentionExtension = Mention.extend({
  addNodeView() {
    return ReactNodeViewRenderer(MentionNodeView, {
      attrs: { contenteditable: "false" },
    });
  },
});
