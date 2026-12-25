import { useEmojiData, type EmojiData, type EmojiPackData } from '@/contexts/EmojiDataContext';
import { useStickerData } from '@/contexts/StickerDataContext';

export type PackKind = 'emoji' | 'sticker';

export interface PackKindConfig {
  kind: PackKind;
  /** Table holding pack metadata. */
  packsTable: 'emoji_packs' | 'sticker_packs';
  /** Table holding pack items. */
  itemsTable: 'custom_emojis' | 'stickers';
  /** Subscription table. */
  subsTable: 'user_emoji_subscriptions' | 'user_sticker_subscriptions';
  /** Route prefix for catalog/detail/create/edit. */
  basePath: string;
  /** Singular/plural nouns used in UI copy. */
  itemOne: string;
  itemMany: string;
  catalogTitle: string;
  packDetailTitle: string;
  newPackTitle: string;
  defaultNamePlaceholder: string;
  slugPlaceholder: string;
  slugSuffix: string;
  /** The other catalog, linked in the header. */
  otherPath: string;
  otherLabel: string;
}

export const PACK_KIND_CONFIG: Record<PackKind, PackKindConfig> = {
  emoji: {
    kind: 'emoji',
    packsTable: 'emoji_packs',
    itemsTable: 'custom_emojis',
    subsTable: 'user_emoji_subscriptions',
    basePath: '/emojis',
    itemOne: 'эмодзи',
    itemMany: 'эмодзи',
    catalogTitle: 'Эмодзи-паки',
    packDetailTitle: 'Пак эмодзи',
    newPackTitle: 'Новый пак',
    defaultNamePlaceholder: 'Например, Коната',
    slugPlaceholder: 'my-emoji-pack',
    slugSuffix: '/emojis/pack/',
    otherPath: '/stickers',
    otherLabel: 'Стикеры',
  },
  sticker: {
    kind: 'sticker',
    packsTable: 'sticker_packs',
    itemsTable: 'stickers',
    subsTable: 'user_sticker_subscriptions',
    basePath: '/stickers',
    itemOne: 'стикер',
    itemMany: 'стикеров',
    catalogTitle: 'Стикер-паки',
    packDetailTitle: 'Пак стикеров',
    newPackTitle: 'Новый стикер-пак',
    defaultNamePlaceholder: 'Например, Котики',
    slugPlaceholder: 'my-sticker-pack',
    slugSuffix: '/stickers/pack/',
    otherPath: '/emojis',
    otherLabel: 'Эмодзи',
  },
};

/**
 * Returns the pack store for the given kind. Both hooks are called
 * unconditionally (rules of hooks); only one store is consumed by callers.
 */
export function usePackData(kind: PackKind) {
  const emoji = useEmojiData();
  const sticker = useStickerData();
  return kind === 'emoji' ? emoji : sticker;
}

export type { EmojiData, EmojiPackData };
