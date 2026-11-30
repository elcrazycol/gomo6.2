import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  attachmentBlobCacheBytes,
  attachmentBlobCacheSize,
  cacheAttachmentUrl,
  clearAttachmentBlobCache,
  getCachedAttachmentUrl,
  getOrLoadAttachmentUrl,
  releaseAttachmentUrl,
  retainAttachmentUrl,
  subscribeAttachmentProgress,
  __resetAttachmentScheduler,
} from "./attachmentBlobCache";

const MB = 1024 * 1024;
const MAX_ENTRIES = 32;

describe("attachment blob cache", () => {
  beforeEach(() => {
    if (typeof URL.revokeObjectURL !== "function") {
      URL.revokeObjectURL = () => {};
    }
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    clearAttachmentBlobCache();
    __resetAttachmentScheduler();
    vi.mocked(URL.revokeObjectURL).mockClear();
  });

  afterEach(() => {
    clearAttachmentBlobCache();
    __resetAttachmentScheduler();
    vi.restoreAllMocks();
  });

  it("returns the cached url and revokes everything on clear", () => {
    cacheAttachmentUrl("a", "blob:a", 10);
    cacheAttachmentUrl("b", "blob:b", 10);
    expect(getCachedAttachmentUrl("a")).toBe("blob:a");

    clearAttachmentBlobCache();
    expect(attachmentBlobCacheSize()).toBe(0);
    expect(attachmentBlobCacheBytes()).toBe(0);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:a");
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:b");
  });

  it("evicts the oldest entry past the count limit", () => {
    for (let i = 0; i < MAX_ENTRIES; i += 1) cacheAttachmentUrl(`k${i}`, `blob:${i}`, 10);
    cacheAttachmentUrl("k-new", "blob:new", 10);

    expect(attachmentBlobCacheSize()).toBe(MAX_ENTRIES);
    expect(getCachedAttachmentUrl("k0")).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:0");
  });

  it("evicts by total bytes, not just count", () => {
    for (let i = 0; i < 7; i += 1) cacheAttachmentUrl(`k${i}`, `blob:${i}`, 10 * MB);

    // 7 × 10MB = 70MB > 64MB → the oldest is dropped, 60MB remains.
    expect(attachmentBlobCacheSize()).toBe(6);
    expect(attachmentBlobCacheBytes()).toBe(60 * MB);
    expect(getCachedAttachmentUrl("k0")).toBeNull();
  });

  it("holds a large clip only while it is on screen", () => {
    cacheAttachmentUrl("big", "blob:big", 20 * MB); // > per-entry cap → transient
    retainAttachmentUrl("big");
    expect(getCachedAttachmentUrl("big")).toBe("blob:big");

    releaseAttachmentUrl("big");
    expect(getCachedAttachmentUrl("big")).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:big");
    expect(attachmentBlobCacheBytes()).toBe(0);
  });

  it("never evicts an in-use (retained) url", () => {
    for (let i = 0; i < MAX_ENTRIES; i += 1) cacheAttachmentUrl(`k${i}`, `blob:${i}`, 10);
    retainAttachmentUrl("k0");
    cacheAttachmentUrl("k-new", "blob:new", 10);

    expect(getCachedAttachmentUrl("k0")).toBe("blob:0");
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:1");
    releaseAttachmentUrl("k0");
  });
});

describe("single-flight attachment loads", () => {
  beforeEach(() => {
    if (typeof URL.revokeObjectURL !== "function") URL.revokeObjectURL = () => {};
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    clearAttachmentBlobCache();
  });

  afterEach(() => {
    clearAttachmentBlobCache();
    __resetAttachmentScheduler();
    vi.restoreAllMocks();
  });

  it("shares one load between concurrent callers", async () => {
    const loader = vi.fn(async () => ({ url: "blob:shared", bytes: 100 }));
    const a = getOrLoadAttachmentUrl("k", loader);
    const b = getOrLoadAttachmentUrl("k", loader);

    await expect(Promise.all([a.promise, b.promise])).resolves.toEqual(["blob:shared", "blob:shared"]);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(getCachedAttachmentUrl("k")).toBe("blob:shared");

    a.release();
    b.release();
  });

  it("aborts the load once the last waiter leaves", async () => {
    let signal: AbortSignal | undefined;
    let settle: (value: { url: string; bytes: number } | null) => void = () => {};
    const loader = (s: AbortSignal) => {
      signal = s;
      return new Promise<{ url: string; bytes: number } | null>((resolve) => {
        settle = resolve;
      });
    };
    const a = getOrLoadAttachmentUrl("k", loader);
    const b = getOrLoadAttachmentUrl("k", loader);

    a.release();
    expect(signal?.aborted).toBe(false);
    b.release();
    expect(signal?.aborted).toBe(true);
    // Free the scheduler slot this test occupies.
    settle(null);
  });
});

describe("two-tier cache", () => {
  beforeEach(() => {
    if (typeof URL.revokeObjectURL !== "function") URL.revokeObjectURL = () => {};
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    clearAttachmentBlobCache();
  });

  afterEach(() => {
    clearAttachmentBlobCache();
    __resetAttachmentScheduler();
    vi.restoreAllMocks();
  });

  it("keeps a whole chat's previews in memory (far past the clip limit)", () => {
    // 120 photos: the old single 32-entry cache dropped them after six albums,
    // so scrolling back re-downloaded and re-decrypted everything.
    for (let i = 0; i < 120; i += 1) {
      cacheAttachmentUrl(`u/msg/${i}.jpg.preview.jpg`, `blob:p${i}`, 80 * 1024);
    }

    expect(attachmentBlobCacheSize()).toBe(120);
    expect(getCachedAttachmentUrl("u/msg/0.jpg.preview.jpg")).toBe("blob:p0");
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  });

  it("treats a video poster as a preview, not as a clip", () => {
    for (let i = 0; i < 40; i += 1) {
      cacheAttachmentUrl(`u/msg/${i}.mp4.poster.jpg`, `blob:poster${i}`, 90 * 1024);
    }

    expect(attachmentBlobCacheSize()).toBe(40);
    expect(getCachedAttachmentUrl("u/msg/0.mp4.poster.jpg")).toBe("blob:poster0");
  });

  it("never drops a preview to make room for a clip", () => {
    for (let i = 0; i < 40; i += 1) {
      cacheAttachmentUrl(`u/msg/${i}.jpg.preview.jpg`, `blob:p${i}`, 80 * 1024);
    }
    // 40 × 8 MB blows through the 64 MB heavy budget on its own.
    for (let i = 0; i < 40; i += 1) {
      cacheAttachmentUrl(`u/msg/${i}.mp4`, `blob:clip${i}`, 8 * MB);
    }

    for (let i = 0; i < 40; i += 1) {
      expect(getCachedAttachmentUrl(`u/msg/${i}.jpg.preview.jpg`)).toBe(`blob:p${i}`);
    }
    expect(attachmentBlobCacheSize()).toBeGreaterThan(40);
  });
});

describe("download scheduler", () => {
  beforeEach(() => {
    if (typeof URL.revokeObjectURL !== "function") URL.revokeObjectURL = () => {};
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    clearAttachmentBlobCache();
  });

  afterEach(() => {
    clearAttachmentBlobCache();
    __resetAttachmentScheduler();
    vi.restoreAllMocks();
  });

  it("limits how many previews download at once", async () => {
    const started: string[] = [];
    const settlers: Array<(value: { url: string; bytes: number } | null) => void> = [];
    const flights = Array.from({ length: 7 }, (_, i) => getOrLoadAttachmentUrl(`u/${i}.preview.jpg`, () => {
      started.push(`u/${i}.preview.jpg`);
      return new Promise<{ url: string; bytes: number } | null>((resolve) => {
        settlers.push(resolve);
      });
    }));

    // Seven previews requested at once: an album must not open seven sockets.
    expect(started).toHaveLength(4);

    settlers.shift()?.({ url: "blob:done", bytes: 10 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(started).toHaveLength(5);

    flights.forEach((flight) => flight.release());
  });

  it("gives the slot back when a queued load is cancelled", async () => {
    const started: string[] = [];
    const settlers: Array<(value: { url: string; bytes: number } | null) => void> = [];
    const load = (key: string) => getOrLoadAttachmentUrl(key, () => {
      started.push(key);
      return new Promise<{ url: string; bytes: number } | null>((resolve) => {
        settlers.push(resolve);
      });
    });

    // Fill every preview slot, then queue four more and cancel them.
    const running = Array.from({ length: 4 }, (_, i) => load(`q/${i}.preview.jpg`));
    expect(started).toHaveLength(4);
    const queued = Array.from({ length: 4 }, (_, i) => load(`q/cancelled${i}.preview.jpg`));
    queued.forEach((flight) => flight.release());

    // Let the running ones finish so their slots are handed to the queue.
    settlers.splice(0).forEach((settle) => settle({ url: "blob:x", bytes: 1 }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    // All four slots must be usable again: a cancelled row used to burn one
    // forever, which stalled every later photo after a few list remounts.
    const fresh = Array.from({ length: 4 }, (_, i) => load(`q/fresh${i}.preview.jpg`));
    expect(started.filter((key) => key.includes("fresh"))).toHaveLength(4);

    fresh.forEach((flight) => flight.release());
    running.forEach((flight) => flight.release());
  });

  it("reports byte progress to a subscriber", async () => {
    let progress = 0;
    const flight = getOrLoadAttachmentUrl("u/progress.preview.jpg", async (_signal, onProgress) => {
      onProgress(25);
      onProgress(70);
      return { url: "blob:progress", bytes: 10 };
    });
    const unsubscribe = subscribeAttachmentProgress("u/progress.preview.jpg", (percent) => {
      progress = percent;
    });

    await flight.promise;
    expect(progress).toBe(70);
    unsubscribe();
    flight.release();
  });
});

