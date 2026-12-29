import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PackPreviewSheet } from './PackPreviewSheet';
import type { EmojiPackData } from '@/contexts/EmojiDataContext';

const { mockStore } = vi.hoisted(() => ({
  mockStore: {
    subscribedPackIds: new Set<string>(),
    subscribedPacks: [] as EmojiPackData[],
    ownedPacks: [] as EmojiPackData[],
    isLoading: false,
    subscribeToPack: vi.fn(),
    unsubscribeFromPack: vi.fn(),
    refreshData: vi.fn(),
  },
}));

const { mockRawRequest } = vi.hoisted(() => ({
  mockRawRequest: vi.fn(),
}));

vi.mock('@/lib/assetPacks', () => ({
  PACK_KIND_CONFIG: {
    emoji: { packsTable: 'emoji_packs' },
    sticker: { packsTable: 'sticker_packs' },
  },
  usePackData: () => mockStore,
}));

vi.mock('@/integrations/api/client', () => ({
  apiClient: { rawRequest: mockRawRequest },
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function emoji(id: string, packId: string, name: string) {
  return {
    id,
    pack_id: packId,
    name,
    image_url: `${id}.webp`,
    is_animated: false,
    unicode_triggers: [],
  };
}

function pack(overrides: Partial<EmojiPackData> = {}): EmojiPackData {
  return {
    id: 'pack-1',
    name: 'Котики',
    slug: 'kotiki',
    description: null,
    icon_url: null,
    author_id: 'author-1',
    emoji_count: 2,
    subscriber_count: 5,
    is_public: true,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    emojis: [emoji('e1', 'pack-1', 'cat'), emoji('e2', 'pack-1', 'cat2')],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockStore.subscribedPackIds = new Set();
  mockStore.subscribedPacks = [];
  mockStore.ownedPacks = [];
  mockStore.subscribeToPack.mockResolvedValue(true);
  mockStore.unsubscribeFromPack.mockResolvedValue(true);
  mockRawRequest.mockReset();
});

describe('PackPreviewSheet', () => {
  it('shows an installed pack with its grid and adds a missing emoji pack on tap', async () => {
    const installed = pack({ id: 'pack-1', name: 'Котики' });
    const remote = pack({
      id: 'pack-2',
      name: 'Собачки',
      emojis: [emoji('e3', 'pack-2', 'dog')],
    });
    mockStore.subscribedPackIds = new Set(['pack-1']);
    mockStore.subscribedPacks = [installed];
    mockRawRequest.mockResolvedValue({ success: true, data: remote });

    render(
      <PackPreviewSheet
        open
        onOpenChange={() => {}}
        kind="emoji"
        packIds={['pack-1', 'pack-2']}
      />,
    );

    expect(await screen.findByText('Котики')).toBeInTheDocument();
    expect(await screen.findByText('Собачки')).toBeInTheDocument();
    expect(mockRawRequest).toHaveBeenCalledWith('/api/v1/emoji_packs/by-id/pack-2');
    expect(screen.getByRole('button', { name: 'Убрать пак из установленных' })).toHaveTextContent('Добавлено');

    const addButton = screen.getByRole('button', { name: 'Добавить пак' });
    fireEvent.click(addButton);

    await waitFor(() => {
      expect(mockStore.subscribeToPack).toHaveBeenCalledWith('pack-2', expect.objectContaining({ name: 'Собачки' }));
    });
  });

  it('removes an installed pack from its sheet', async () => {
    const installed = pack({ id: 'pack-1', name: 'Котики' });
    mockStore.subscribedPackIds = new Set(['pack-1']);
    mockStore.subscribedPacks = [installed];

    render(
      <PackPreviewSheet open onOpenChange={() => {}} kind="emoji" packIds={['pack-1']} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Убрать пак из установленных' }));

    await waitFor(() => {
      expect(mockStore.unsubscribeFromPack).toHaveBeenCalledWith('pack-1');
    });
  });

  it('fetches and renders a sticker pack by id via the by-id endpoint', async () => {
    mockRawRequest.mockResolvedValue({
      success: true,
      data: {
        id: 'sp-1',
        name: 'Стикеры',
        slug: 'stickers',
        description: null,
        icon_url: null,
        author_id: 'author-1',
        sticker_count: 1,
        subscriber_count: 2,
        is_public: true,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        stickers: [{ id: 's1', pack_id: 'sp-1', name: 'Кот', image_url: 's1.webp', is_animated: false }],
      },
    });

    render(
      <PackPreviewSheet open onOpenChange={() => {}} kind="sticker" packIds={['sp-1']} />,
    );

    expect(await screen.findByText('Стикеры')).toBeInTheDocument();
    expect(screen.getByText('1 стикеров')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Кот' })).toBeInTheDocument();
    expect(mockRawRequest).toHaveBeenCalledWith('/api/v1/sticker_packs/by-id/sp-1');
  });

  it('marks an owned pack as yours without an install button', async () => {
    mockStore.ownedPacks = [pack({ id: 'pack-1', name: 'Мой пак' })];
    render(
      <PackPreviewSheet open onOpenChange={() => {}} kind="emoji" packIds={['pack-1']} />,
    );

    expect(screen.getByText('Мой пак')).toBeInTheDocument();
    expect(screen.getByText('Ваш пак')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Добавить пак|Убрать пак/ })).not.toBeInTheDocument();
  });

  it('falls back to the sticker itself when its pack no longer exists', async () => {
    mockRawRequest.mockRejectedValue(new Error('not found'));
    render(
      <PackPreviewSheet
        open
        onOpenChange={() => {}}
        kind="sticker"
        packIds={['gone']}
        fallbackItems={[{
          id: 's1',
          pack_id: 'gone',
          name: 'Старый стикер',
          image_url: 'old.webp',
          is_animated: false,
          unicode_triggers: [],
        }]}
      />,
    );

    expect(await screen.findByText('Стикер')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Старый стикер' })).toBeInTheDocument();
  });
});
