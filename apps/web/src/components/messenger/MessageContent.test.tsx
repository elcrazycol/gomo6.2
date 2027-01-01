import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { parseGiftContent, MessageContent } from './MessageContent';
import type { Attachment } from './types';
import { cacheAttachmentUrl, clearAttachmentBlobCache } from './attachmentBlobCache';

vi.mock('@/components/share/ShareCard', () => ({
  ShareCard: ({ target }: any) => (
    <div data-testid="share-card" data-type={target.type} data-id={target.id} />
  ),
}));

describe('parseGiftContent', () => {
  it('parses valid gift content', () => {
    const result = parseGiftContent('__GIFT__:gift-123:Розовый единорог:gifts/unicorn.png');
    expect(result).toEqual({
      giftId: 'gift-123',
      giftName: 'Розовый единорог',
      imageUrl: 'gifts/unicorn.png',
    });
  });

  it('parses gift with empty imageUrl', () => {
    const result = parseGiftContent('__GIFT__:gift-456:Подарок:');
    expect(result).toEqual({
      giftId: 'gift-456',
      giftName: 'Подарок',
      imageUrl: '',
    });
  });

  it('parses gift with complex name', () => {
    const result = parseGiftContent('__GIFT__:abc:Gift with spaces and emojis 🎉:img.png');
    expect(result).toEqual({
      giftId: 'abc',
      giftName: 'Gift with spaces and emojis 🎉',
      imageUrl: 'img.png',
    });
  });

  it('returns null for non-gift content', () => {
    expect(parseGiftContent('Hello world')).toBeNull();
  });

  it('returns null for empty string', () => {
    expect(parseGiftContent('')).toBeNull();
  });

  it('returns null for partial gift format', () => {
    expect(parseGiftContent('__GIFT__:gift-123')).toBeNull();
    expect(parseGiftContent('__GIFT__:gift-123:name')).toBeNull();
  });

  it('returns null for content without __GIFT__ prefix', () => {
    expect(parseGiftContent('GIFT__:id:name:url')).toBeNull();
  });
});

function makeImageAttachment(url: string, id: string): Attachment {
  return {
    id,
    url,
    type: 'image',
    name: `${id}.jpg`,
    size: 1000,
    mime: 'image/jpeg',
    meta: JSON.stringify({ width: 800, height: 600 }),
  };
}

describe('MessageContent share token', () => {
  it('renders a ShareCard for a __SHARE__ token', () => {
    const { container } = render(<MessageContent content="__SHARE__:thread:t-123" />);
    const card = container.querySelector('[data-testid="share-card"]');
    expect(card).toBeInTheDocument();
    expect(card).toHaveAttribute('data-type', 'thread');
    expect(card).toHaveAttribute('data-id', 't-123');
    expect(screen.queryByText('__SHARE__:thread:t-123')).not.toBeInTheDocument();
  });

  it('renders a ShareCard for a wall share token', () => {
    const { container } = render(<MessageContent content="__SHARE__:wall:w-9" />);
    const card = container.querySelector('[data-testid="share-card"]');
    expect(card).toBeInTheDocument();
    expect(card).toHaveAttribute('data-type', 'wall');
  });

  it('does not render a ShareCard for plain text', () => {
    const { container } = render(<MessageContent content="обычный текст" />);
    expect(container.querySelector('[data-testid="share-card"]')).not.toBeInTheDocument();
  });
});

describe('MessageContent video tiles', () => {
  const videoAttachment: Attachment = {
    id: 'v1',
    url: 'u/v.mp4',
    type: 'video',
    name: 'v.mp4',
    size: 10,
    mime: 'video/mp4',
    meta: JSON.stringify({ preview_key: 'u/v.mp4.poster.jpg', duration: 12, width: 1280, height: 720 }),
  };

  beforeEach(() => {
    // Storage is irrelevant here; a 404 stops the loader on the first try.
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, headers: { get: () => null } })));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows a poster still, never the clip, in an album tile', () => {
    const { container } = render(
      <MessageContent content="" attachments={[videoAttachment, makeImageAttachment('a.jpg', 'a')]} />,
    );

    // A grid tile is an <img>: handing a JPEG poster (or a 30 MB .mp4) to a
    // <video> element is what left album videos stuck on their placeholder.
    expect(container.querySelector('video')).toBeNull();
    const tile = container.querySelector('.msg-media-mosaic-tile');
    expect(tile).toBeInTheDocument();
    expect(tile?.querySelector('.msg-media-mosaic-duration')?.textContent).toBe('0:12');
  });

  it('waits for a tap before loading the clip in a single bubble', () => {
    const { container } = render(<MessageContent content="" attachments={[videoAttachment]} />);

    expect(container.querySelector('.msg-video-bubble')).toBeInTheDocument();
    expect(container.querySelector('video')).toBeNull();
    expect(container.querySelector('.msg-video-duration')?.textContent).toBe('0:12');
    expect(screen.getByRole('button', { name: /Воспроизвести/ })).toBeInTheDocument();
  });

  it('does not autoplay a cached clip when the chat is opened again', async () => {
    // Re-entering a chat after playing a clip: the bytes are still in the blob
    // cache, but the row must still start as a poster with a play button.
    cacheAttachmentUrl(videoAttachment.url, 'blob:clip-cached', 2048);
    const first = render(<MessageContent content="" attachments={[videoAttachment]} />);

    expect(first.container.querySelector('video')).toBeNull();
    expect(screen.getByRole('button', { name: /Воспроизвести/ })).toBeInTheDocument();
    first.unmount();

    const second = render(<MessageContent content="" attachments={[videoAttachment]} />);
    expect(second.container.querySelector('video')).toBeNull();
    expect(screen.getByRole('button', { name: /Воспроизвести/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Воспроизвести/ }));
    await waitFor(() => expect(second.container.querySelector('video')).not.toBeNull());
    expect(second.container.querySelector('video')).toHaveAttribute('src', 'blob:clip-cached');
    URL.revokeObjectURL ??= () => {};
    clearAttachmentBlobCache();
  });
});

describe('MessageContent download ring', () => {
  const photo: Attachment = {
    id: 'p1',
    url: 'u/ring.jpg',
    type: 'image',
    name: 'ring.jpg',
    size: 10,
    mime: 'image/jpeg',
    meta: JSON.stringify({ preview_key: 'u/ring.jpg.preview.jpg', width: 1280, height: 960 }),
  };

  beforeEach(() => {
    // The suite's IntersectionObserver polyfill never reports an intersection,
    // so lazy-gated rows would never start loading. Fire it immediately.
    class ImmediateObserver {
      constructor(private readonly cb: IntersectionObserverCallback) {}
      observe(target: Element) {
        this.cb([{ isIntersecting: true, target } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
      }
      unobserve() {}
      disconnect() {}
      takeRecords() { return []; }
    }
    vi.stubGlobal('IntersectionObserver', ImmediateObserver);
    // The loader refuses to run without a session hint; a CSRF cookie is enough.
    document.cookie = 'gomo6_csrf=test';
    if (typeof URL.revokeObjectURL !== 'function') {
      URL.revokeObjectURL = () => {};
    }
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    clearAttachmentBlobCache();
    vi.restoreAllMocks();
  });

  it('shows a byte-progress ring while a fresh preview downloads', () => {
    vi.useFakeTimers();
    // A load that never finishes: the ring must appear on its own.
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    render(<MessageContent content="" attachments={[photo]} />);

    expect(document.querySelector('.attachment-progress-ring')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(200);
    });

    const ring = document.querySelector('.attachment-progress-ring');
    expect(ring).not.toBeNull();
    expect(ring?.getAttribute('aria-label')).toContain('Загрузка');
  });

  it('does not flash a ring for a preview that is already in memory', () => {
    cacheAttachmentUrl('u/ring.jpg.preview.jpg', 'blob:cached-ring', 80 * 1024);
    render(<MessageContent content="" attachments={[photo]} />);

    expect(document.querySelector('.attachment-progress-ring')).toBeNull();
    const box = document.querySelector('.msg-attachment-image');
    expect(box).toHaveClass('is-loaded');
    expect(box).toHaveClass('is-instant');
  });
});

describe('MessageContent media mosaic', () => {
  it('renders every photo of a two-photo album', () => {
    const { container } = render(
      <MessageContent
        content=""
        attachments={[makeImageAttachment('a.jpg', 'a'), makeImageAttachment('b.jpg', 'b')]}
      />,
    );
    const mosaic = container.querySelector('.msg-media-mosaic');
    expect(mosaic).toBeInTheDocument();
    expect(mosaic).toHaveClass('mosaic-count-2');
    expect(container.querySelectorAll('.msg-media-mosaic-tile')).toHaveLength(2);
    expect(container.querySelector('.is-media-grid')).not.toBeInTheDocument();
  });

  it('renders a ten-photo mosaic without hiding any tile', () => {
    // Telegram's album cap: ten photos live in one message and one mosaic.
    const attachments = Array.from({ length: 10 }, (_, index) => makeImageAttachment(`${index}.jpg`, `${index}`));
    const { container } = render(<MessageContent content="" attachments={attachments} />);
    expect(container.querySelector('.msg-media-mosaic')).toHaveClass('mosaic-count-10');
    expect(container.querySelectorAll('.msg-media-mosaic-tile')).toHaveLength(10);
  });

  it('keeps a single photo in the stable single-attachment renderer', () => {
    const { container } = render(
      <MessageContent content="" attachments={[makeImageAttachment('a.jpg', 'a')]} />,
    );
    expect(container.querySelector('.msg-media-mosaic')).not.toBeInTheDocument();
    expect(container.querySelector('.msg-attachment-image')).toBeInTheDocument();
  });

  it('opens the lightbox from a carousel slide and closes on Escape', async () => {
    render(
      <MessageContent
        content=""
        attachments={[makeImageAttachment('a.jpg', 'a'), makeImageAttachment('b.jpg', 'b')]}
      />,
    );
    const tiles = document.body.querySelectorAll('.msg-media-mosaic-tile');
    fireEvent.click(tiles[1]);
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('opens the lightbox from a single photo', async () => {
    render(<MessageContent content="" attachments={[makeImageAttachment('a.jpg', 'a')]} />);
    const openButton = document.body.querySelector('.msg-attachment-open');
    expect(openButton).toBeInTheDocument();
    fireEvent.click(openButton!);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });
});

describe("GiftDetailDialog", () => {
  it("reads the gift through the shared API client, not a raw fetch", async () => {
    const { apiClient } = await import("@/integrations/api/client");
    const requestSpy = vi.spyOn(apiClient, "request").mockResolvedValue({
      success: true,
      data: [],
    } as never);
    const { GiftDetailDialog } = await import("./MessageContent");
    const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <GiftDetailDialog giftId="gift-1" recipientId="user-2" open onOpenChange={() => {}} />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(requestSpy).toHaveBeenCalledWith("/api/v1/user_gifts?recipient_id=eq.user-2&limit=50"),
    );
    requestSpy.mockRestore();
  });
});

describe('sticker messages', () => {
  it('renders a standalone sticker image from the payload', () => {
    render(
      <MessageContent
        content=""
        payload={{
          sticker_id: 'sticker-1',
          pack_id: 'pack-1',
          image_url: 'u1/pack-1/cat.webp',
          name: 'Кот',
          is_animated: false,
        }}
      />,
    );
    const img = screen.getByRole('img', { name: 'Кот' });
    expect(img).toHaveClass('msg-sticker-image');
    expect(img.getAttribute('src')).toContain('/storage/v1/object/emojis/u1/pack-1/cat.webp');
  });
});


describe('MessageContent rich messages', () => {
  const richContent = JSON.stringify({
    v: 1,
    blocks: [
      { type: 'heading', level: 2, text: 'Заголовок' },
      { type: 'buttons', buttons: [{ text: 'Ещё', callback_data: 'more' }] },
    ],
  });

  it('renders a rich message only when typed rich', () => {
    const onBotCallback = vi.fn();
    const { container } = render(
      <MessageContent content={richContent} messageType="rich" messageId="m1" onBotCallback={onBotCallback} />,
    );
    expect(screen.getByText('Заголовок').tagName).toBe('H2');
    fireEvent.click(screen.getByRole('button', { name: 'Ещё' }));
    expect(onBotCallback).toHaveBeenCalledWith('m1', 'more');
    expect(container.querySelector('.rich-message')).toBeInTheDocument();
  });

  it('does not render spoofed JSON text from a regular text message as rich', () => {
    const { container } = render(<MessageContent content={richContent} messageType="text" />);
    expect(container.querySelector('.rich-message')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ещё' })).not.toBeInTheDocument();
    expect(container.textContent).toContain('"blocks"');
  });
});

describe('MessageContent wire formatting', () => {
  it('renders inline code/mark/sub/sup/bold through MessengerRichText', () => {
    const { container } = render(
      <MessageContent
        content="[b]жирный[/b] и [code]gomo6_code[/code] [mark]маркер[/mark] x[sub]2[/sub]"
        messageType="text"
      />,
    );
    expect(container.querySelector('strong')?.textContent).toBe('жирный');
    expect(container.querySelector('button.msg-inline-code')?.textContent).toBe('gomo6_code');
    expect(container.querySelector('mark')?.textContent).toBe('маркер');
    expect(container.querySelector('sub')?.textContent).toBe('2');
    expect(container.textContent).not.toContain('[code]');
  });
});
