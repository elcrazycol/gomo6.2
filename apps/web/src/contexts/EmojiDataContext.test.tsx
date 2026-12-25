import { renderHook, act, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ReactNode } from 'react';
import { EmojiDataProvider, useEmojiData } from './EmojiDataContext';

// The provider fetches the current user and the user's emoji subscriptions on
// mount. Stub all of it so the test exercises resolveEmojis in isolation.
const mockRawRequest = vi.fn();
const mockRpc = vi.fn();
const mockGetUser = vi.fn();

vi.mock('@/integrations/api/client', () => ({
  apiClient: {
    rawRequest: (...args: unknown[]) => mockRawRequest(...args),
    getCurrentUser: () => Promise.resolve(null),
  },
}));

vi.mock('@/integrations/api/compat', () => ({
  api: {
    auth: {
      getUser: () => mockGetUser(),
    },
    rpc: (...args: unknown[]) => mockRpc(...args),
  },
}));

vi.mock('@/utils/emojiCache', () => ({
  loadEmojiCache: () => null,
  saveEmojiCache: () => {},
}));

// TanStack Query is used for the shared auth query; give it a real client.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}><EmojiDataProvider>{children}</EmojiDataProvider></QueryClientProvider>;
}

beforeEach(() => {
  vi.clearAllMocks();
  // Signed-in user so the subscriptions fetch path runs (and fails fast).
  mockGetUser.mockResolvedValue({ data: { user: { id: 'u-1' } } });
  mockRawRequest.mockRejectedValue(new Error('Rate limit exceeded. Please slow down.'));
  mockRpc.mockRejectedValue(new Error('Rate limit exceeded. Please slow down.'));
});

describe('EmojiDataContext resolveEmojis failure', () => {
  it('marks ids as failed on error so components stop re-requesting', async () => {
    const { result } = renderHook(() => useEmojiData(), { wrapper });

    await act(async () => {
      await result.current.resolveEmojis(['emoji-1']);
    });

    // A failed resolve must record the id as failed — otherwise every render
    // of EmojiInline/CustomEmojiNode re-fires the request (REST + RPC = 2
    // requests per emoji per render), turning a 429 into a self-sustaining
    // storm that burns the global rate-limit budget.
    await waitFor(() => {
      expect(result.current.failedEmojiIds.has('emoji-1')).toBe(true);
    });

    // Subsequent calls with the same id are no-ops (no network traffic).
    const callsBefore = mockRawRequest.mock.calls.length + mockRpc.mock.calls.length;
    await act(async () => {
      await result.current.resolveEmojis(['emoji-1']);
    });
    expect(mockRawRequest.mock.calls.length + mockRpc.mock.calls.length).toBe(callsBefore);
  });

  it('still resolves emojis when the REST path succeeds', async () => {
    mockRawRequest.mockResolvedValue({
      data: [{ id: 'emoji-2', pack_id: 'p', name: 'e', image_url: '/e.webp', is_animated: false }],
    });

    const { result } = renderHook(() => useEmojiData(), { wrapper });

    await act(async () => {
      await result.current.resolveEmojis(['emoji-2']);
    });

    await waitFor(() => {
      expect(result.current.allEmojis.has('emoji-2')).toBe(true);
    });
    expect(result.current.failedEmojiIds.has('emoji-2')).toBe(false);
  });
});

describe('EmojiDataContext subscriptions loading', () => {
  it('collapses concurrent refreshes onto one subscriptions pair', async () => {
    // Mount load fails (default mock) so no TTL snapshot exists; the two
    // racing refreshes must then share a single in-flight load.
    const { result } = renderHook(() => useEmojiData(), { wrapper });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    mockRawRequest.mockResolvedValue({ data: [] });
    mockRawRequest.mockClear();

    // Two background refreshes racing (mount/auth/focus drivers firing at
    // once) must share a single in-flight load: one subscriptions call + one
    // owned-packs call, not two pairs.
    await act(async () => {
      await Promise.all([result.current.refreshData(), result.current.refreshData()]);
    });

    expect(mockRawRequest).toHaveBeenCalledTimes(2);
  });

  it('refreshData forces a fresh snapshot even inside the TTL window', async () => {
    mockRawRequest.mockResolvedValue({ data: [] });

    const { result } = renderHook(() => useEmojiData(), { wrapper });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    const afterMount = mockRawRequest.mock.calls.length;

    await act(async () => {
      await result.current.refreshData();
    });

    // refreshData is called after mutations (adding/removing emojis, editing a
    // pack), so it must bypass the TTL and re-read both lists.
    expect(mockRawRequest.mock.calls.length).toBe(afterMount + 2);
  });
});

describe('EmojiDataContext stale emoji invalidation', () => {
  it('drops emojis that disappeared from a pack after refresh', async () => {
    const packWithTwo = {
      id: 'p1', name: 'Pack', slug: 'pack', description: null, icon_url: null,
      author_id: 'u-1', emoji_count: 2, subscriber_count: 0, is_public: true,
      created_at: '', updated_at: '',
      emojis: [
        { id: 'e1', pack_id: 'p1', name: 'one', image_url: '1.webp', is_animated: false, unicode_triggers: [] },
        { id: 'e2', pack_id: 'p1', name: 'two', image_url: '2.webp', is_animated: false, unicode_triggers: [] },
      ],
    };
    const packWithOne = { ...packWithTwo, emoji_count: 1, emojis: [packWithTwo.emojis[0]] };

    mockRawRequest.mockImplementation((url: string) => {
      if (url.includes('/my-emoji-subscriptions')) return Promise.resolve({ data: [packWithTwo] });
      if (url.includes('/my-emoji-packs')) return Promise.resolve({ data: [] });
      return Promise.resolve({ data: [] });
    });

    const { result } = renderHook(() => useEmojiData(), { wrapper });
    await waitFor(() => {
      expect(result.current.allEmojis.has('e1')).toBe(true);
      expect(result.current.allEmojis.has('e2')).toBe(true);
    });

    mockRawRequest.mockImplementation((url: string) => {
      if (url.includes('/my-emoji-subscriptions')) return Promise.resolve({ data: [packWithOne] });
      if (url.includes('/my-emoji-packs')) return Promise.resolve({ data: [] });
      return Promise.resolve({ data: [] });
    });

    await act(async () => {
      await result.current.refreshData();
    });

    await waitFor(() => {
      expect(result.current.allEmojis.has('e1')).toBe(true);
      expect(result.current.allEmojis.has('e2')).toBe(false);
    });
    expect(result.current.subscribedPacks[0].emojis?.map((e: { id: string }) => e.id)).toEqual(['e1']);
  });
});

describe('EmojiDataContext resolveEmojis batching', () => {
  it('collapses same-tick requests into one REST call and dedupes ids', async () => {
    mockRawRequest.mockResolvedValue({ data: [] });
    const { result } = renderHook(() => useEmojiData(), { wrapper });
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    mockRawRequest.mockClear();

    await act(async () => {
      await Promise.all([
        result.current.resolveEmojis(['emoji-a']),
        result.current.resolveEmojis(['emoji-a', 'emoji-b']),
      ]);
    });

    const resolveCalls = mockRawRequest.mock.calls.filter(
      (call) => typeof call[0] === 'string' && call[0].includes('custom_emojis/resolve')
    );
    expect(resolveCalls).toHaveLength(1);
    const init = resolveCalls[0][1] as { body?: string } | undefined;
    const body = JSON.parse(init?.body ?? '{}');
    expect([...body.ids].sort()).toEqual(['emoji-a', 'emoji-b']);
  });
});
