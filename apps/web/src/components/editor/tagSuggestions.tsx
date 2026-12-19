import { Extension } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import { ReactRenderer } from "@tiptap/react";
import type { SuggestionKeyDownProps, SuggestionOptions } from "@tiptap/suggestion";
import { Suggestion } from "@tiptap/suggestion";
import { TagSuggestionList, type TagSuggestionListHandle } from "./TagSuggestionList";
import { displayTag, normalizeTag, type TagsCatalog } from "@/utils/tags";

export interface TagSuggestionItem {
  kind: "trusted" | "alias" | "new";
  slug: string;
  name: string;
  /** For aliases: the canonical trusted tag that replaces the typed alias. */
  targetSlug?: string;
  targetName?: string;
}

export const tagSuggestionPluginKey = new PluginKey("tagSuggestion");

const POPUP_CLASS =
  "z-[9999] w-[calc(100vw-20px)] max-h-64 overflow-y-auto rounded-xl border border-border bg-background/95 shadow-xl backdrop-blur-sm animate-in fade-in-0 zoom-in-95 duration-200 sm:w-auto sm:min-w-[260px] sm:max-w-[320px]";

let popupActive = false;
export const isTagPopupActive = () => popupActive;

const buildSuggestions = (catalog: TagsCatalog, rawQuery: string): TagSuggestionItem[] => {
  const query = normalizeTag(rawQuery);
  const out: TagSuggestionItem[] = [];

  if (query && catalog.blocked.includes(query)) return out;

  const trusted = catalog.tags
    .filter((t) => !query || t.slug.includes(query) || normalizeTag(t.name).includes(query))
    .sort((a, b) => {
      const aExact = a.slug === query ? 0 : a.slug.startsWith(query) ? 1 : 2;
      const bExact = b.slug === query ? 0 : b.slug.startsWith(query) ? 1 : 2;
      if (aExact !== bExact) return aExact - bExact;
      return a.name.localeCompare(b.name);
    });

  for (const t of trusted) {
    out.push({ kind: "trusted", slug: t.slug, name: t.name });
    if (out.length >= 8) break;
  }

  if (query) {
    const alias = catalog.aliases.find(
      (a) => a.slug === query || normalizeTag(a.name) === query,
    );
    if (alias && out.length < 9) {
      out.unshift({
        kind: "alias",
        slug: alias.slug,
        name: alias.name,
        targetSlug: alias.target_slug,
        targetName: alias.target_name,
      });
    }
    const exactTrusted = catalog.tags.some((t) => t.slug === query);
    const exactAlias = Boolean(alias);
    if (!exactTrusted && !exactAlias && out.length < 9) {
      const name = displayTag(rawQuery);
      if (name) out.push({ kind: "new", slug: query, name });
    }
  }

  return out.slice(0, 9);
};

const createTagSuggestion = (
  getCatalog: () => TagsCatalog,
): Omit<SuggestionOptions<TagSuggestionItem, TagSuggestionItem>, "editor"> => ({
  pluginKey: tagSuggestionPluginKey,
  char: "#",
  allowedPrefixes: null,
  allow: ({ state, range }) => {
    if (range.from <= 1) return true;
    const before = state.doc.textBetween(range.from - 1, range.from, "\n", "\n");
    return !/[\p{L}\p{N}_/]/u.test(before);
  },
  items: ({ query }) => buildSuggestions(getCatalog(), query),
  command: ({ editor, range, props }) => {
    const label =
      props.kind === "alias" ? props.targetName || props.targetSlug || props.name : props.name;
    editor
      .chain()
      .focus()
      .insertContentAt(range, [
        { type: "text", text: `#${label}`, marks: [{ type: "hashtag" }] },
        { type: "text", text: " " },
      ])
      .run();
  },
  render: () => {
    let component: ReactRenderer<TagSuggestionListHandle, object> | null = null;
    let unmount: (() => void) | null = null;
    return {
      onStart: (props) => {
        popupActive = true;
        component = new ReactRenderer(TagSuggestionList, {
          props,
          editor: props.editor,
          className: POPUP_CLASS,
        });
        unmount = props.mount(component.element);
      },
      onUpdate: (props) => component?.updateProps(props),
      onKeyDown: (props: SuggestionKeyDownProps) => component?.ref?.onKeyDown(props) ?? false,
      onExit: () => {
        popupActive = false;
        unmount?.();
        component?.destroy();
        component = null;
        unmount = null;
      },
    };
  },
});

export const createTagSuggestionsExtension = (getCatalog: () => TagsCatalog) =>
  Extension.create({
    name: "tagSuggestions",
    addProseMirrorPlugins() {
      return [Suggestion({ editor: this.editor, ...createTagSuggestion(getCatalog) })];
    },
  });

export { buildSuggestions as buildTagSuggestions };
