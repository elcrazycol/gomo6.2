import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cacheAttachmentUrl, clearAttachmentBlobCache, __resetAttachmentScheduler } from "./attachmentBlobCache";
import { useAttachmentSource, videoPosterKey } from "./attachmentMedia";
import type { Attachment } from "./types";

// The authenticated loader reaches for the storage endpoint and the API client;
// both are irrelevant here — the test only cares about the cache contract.
vi.mock("@/utils/storage", () => ({
  storageUrl: (bucket: string, key: string) => `/storage/v1/object/${bucket}/${key}`,
}));
vi.mock("@/integrations/api/client", () => ({
  apiClient: { getToken: () => "token", getCSRFToken: () => "csrf" },
}));

const makeAttachment = (overrides: Partial<Attachment> = {}): Attachment => ({
  id: "a1",
  url: "u1/messenger/a.jpg",
  type: "image",
  name: "a.jpg",
  size: 1000,
  mime: "image/jpeg",
  ...overrides,
});

/** A fetch Response with a real stream so byte progress can be observed. */
function streamResponse(chunks: Uint8Array[], total: number): Response {
  let index = 0;
  return {
    ok: true,
    headers: {
      get: (name: string) => (name.toLowerCase() === "content-length" ? String(total) : "image/jpeg"),
    },
    body: {
      getReader: () => ({
        read: async () => (index < chunks.length
          ? { done: false, value: chunks[index++] }
          : { done: true, value: undefined }),
        releaseLock: () => {},
      }),
    },
    blob: async () => new Blob(chunks as unknown as BlobPart[], { type: "image/jpeg" }),
  } as unknown as Response;
}

let objectUrls = 0;
const fetchMock = vi.fn();

beforeEach(() => {
  clearAttachmentBlobCache();
  __resetAttachmentScheduler();
  objectUrls = 0;
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  URL.createObjectURL = vi.fn(() => `blob:obj-${(objectUrls += 1)}`);
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  clearAttachmentBlobCache();
  __resetAttachmentScheduler();
  vi.unstubAllGlobals();
});

describe("useAttachmentSource", () => {
  it("paints a cached preview on the first render, with no request at all", () => {
    cacheAttachmentUrl("k.preview.jpg", "blob:cached", 80 * 1024);

    const { result } = renderHook(() => useAttachmentSource(makeAttachment(), "k.preview.jpg", true));

    expect(result.current.url).toBe("blob:cached");
    // `instant` is what tells the row not to replay the blur-up transition.
    expect(result.current.instant).toBe(true);
    expect(result.current.ready).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps the loaded picture when the row leaves the viewport", async () => {
    fetchMock.mockResolvedValue(streamResponse([new Uint8Array(1000)], 1000));

    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => useAttachmentSource(makeAttachment(), "k1.preview.jpg", enabled),
      { initialProps: { enabled: true } },
    );

    await waitFor(() => expect(result.current.url).toBe("blob:obj-1"));
    expect(result.current.ready).toBe(true);

    // Scrolling away must not blank the photo — that reset is exactly what made
    // a picture come back blurred until the list was nudged.
    rerender({ enabled: false });
    expect(result.current.url).toBe("blob:obj-1");
    expect(result.current.ready).toBe(true);
  });

  it("loads once and reuses the bytes on a later mount", async () => {
    fetchMock.mockResolvedValue(streamResponse([new Uint8Array(1000)], 1000));

    const first = renderHook(() => useAttachmentSource(makeAttachment(), "k2.preview.jpg", true));
    await waitFor(() => expect(first.result.current.url).toBe("blob:obj-1"));
    first.unmount();

    const second = renderHook(() => useAttachmentSource(makeAttachment(), "k2.preview.jpg", true));
    expect(second.result.current.url).toBe("blob:obj-1");
    expect(second.result.current.instant).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reports the finished download as ready and not loading", async () => {
    fetchMock.mockResolvedValue(streamResponse([new Uint8Array(600), new Uint8Array(400)], 1000));

    const { result } = renderHook(() => useAttachmentSource(makeAttachment(), "k3.preview.jpg", true));

    await waitFor(() => expect(result.current.url).toBe("blob:obj-1"));
    expect(result.current.loading).toBe(false);
    expect(result.current.progress).toBe(100);
    expect(result.current.instant).toBe(false);
  });

  it("does nothing while disabled and nothing is cached", () => {
    const { result } = renderHook(() => useAttachmentSource(makeAttachment(), "k4.preview.jpg", false));
    expect(result.current.url).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("videoPosterKey", () => {
  it("uses the stored poster key from the meta", () => {
    const attachment = makeAttachment({
      type: "video",
      url: "u/m.mp4",
      meta: JSON.stringify({ preview_key: "u/m.mp4.poster.jpg", duration: 12 }),
    });
    expect(videoPosterKey(attachment)).toBe("u/m.mp4.poster.jpg");
  });

  it("falls back to the conventional key for legacy clips", () => {
    expect(videoPosterKey(makeAttachment({ type: "video", url: "u/old.mp4" }))).toBe("u/old.mp4.poster.jpg");
  });
});
