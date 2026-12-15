import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { storageUrl, giftImageUrl, getPublicUrl, uploadFile, removeFile } from "./storage";

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

describe("storageUrl", () => {
  it("returns null for null input", () => {
    expect(storageUrl("bucket", null)).toBeNull();
  });

  it("returns null for undefined input", () => {
    expect(storageUrl("bucket", undefined)).toBeNull();
  });

  it("returns null for empty string", () => {
    expect(storageUrl("bucket", "")).toBeNull();
  });

  it("returns null for whitespace-only string", () => {
    expect(storageUrl("bucket", "  ")).toBeNull();
  });

  it("proxies absolute HTTP URLs through the media proxy", () => {
    expect(storageUrl("bucket", "https://example.com/img.jpg")).toBe(
      "/api/v1/media/proxy?url=https%3A%2F%2Fexample.com%2Fimg.jpg",
    );
  });

  it("proxies absolute HTTP URLs through the media proxy (http)", () => {
    expect(storageUrl("bucket", "http://example.com/img.jpg")).toBe(
      "/api/v1/media/proxy?url=http%3A%2F%2Fexample.com%2Fimg.jpg",
    );
  });

  it("passes photo-editor data URLs through unchanged", () => {
    const dataUrl = "data:image/png;base64,AAAABBBB";
    expect(storageUrl("content", dataUrl)).toBe(dataUrl);
    expect(storageUrl("wall", dataUrl)).toBe(dataUrl);
  });

  it("passes blob URLs through unchanged", () => {
    expect(storageUrl("content", "blob:https://gomo6.wtf/abc-123")).toBe("blob:https://gomo6.wtf/abc-123");
  });

  it("prepends API_BASE_URL for relative storage path", () => {
    const result = storageUrl("bucket", "/storage/v1/object/bucket/key.jpg");
    expect(result).toContain("/storage/v1/object/bucket/key.jpg");
  });

  it("constructs URL from key", () => {
    const result = storageUrl("content", "user123/photo.jpg");
    expect(result).toContain("/storage/v1/object/content/");
    expect(result).toContain("user123");
    expect(result).toContain("photo.jpg");
  });

  describe("wall bucket for anonymous viewers", () => {
    afterEach(() => {
      // Clear the session-hint cookie so tests do not leak into each other.
      document.cookie = "gomo6_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
    });

    it("routes wall image paths through the public /og/wall proxy for guests", () => {
      expect(storageUrl("content", "/storage/v1/object/wall/u1/photo.jpg"))
        .toBe("/og/wall/u1/photo.jpg");
    });

    it("keeps the storage route for wall images when signed in", () => {
      document.cookie = "gomo6_csrf=abc123";
      expect(storageUrl("content", "/storage/v1/object/wall/u1/photo.jpg"))
        .toBe("/storage/v1/object/wall/u1/photo.jpg");
    });

    it("routes bare wall bucket keys through /og/wall for guests", () => {
      expect(storageUrl("wall", "u1/photo.jpg")).toBe("/og/wall/u1/photo.jpg");
    });

    it("keeps bare wall bucket keys on the storage route when signed in", () => {
      document.cookie = "gomo6_csrf=abc123";
      expect(storageUrl("wall", "u1/photo.jpg"))
        .toContain("/storage/v1/object/wall/u1/photo.jpg");
    });

    it("does not rewrite non-wall storage paths for guests", () => {
      expect(storageUrl("content", "/storage/v1/object/post-images/u1/av.jpg"))
        .toBe("/storage/v1/object/post-images/u1/av.jpg");
    });

    it("leaves an already-resolved /og/wall path untouched (no double prefix)", () => {
      // Regression: re-resolving /og/wall/… used to become
      // /storage/v1/object/content/og/wall/… → 404.
      expect(storageUrl("content", "/og/wall/u1/photo.jpg")).toBe("/og/wall/u1/photo.jpg");
    });

    it("leaves an /og path untouched when signed in too", () => {
      document.cookie = "gomo6_csrf=abc123";
      expect(storageUrl("content", "/og/wall/u1/photo.jpg")).toBe("/og/wall/u1/photo.jpg");
    });
  });

  it("encodes key segments", () => {
    const result = storageUrl("bucket", "path with spaces/file.jpg");
    expect(result).toContain(encodeURIComponent("path with spaces"));
    expect(result).toContain(encodeURIComponent("file.jpg"));
  });

  it("strips leading slashes from key", () => {
    const result = storageUrl("bucket", "/leading/slash.jpg");
    expect(result).not.toContain("//leading");
  });
});

describe("giftImageUrl", () => {
  it("returns null for null input", () => {
    expect(giftImageUrl(null)).toBeNull();
  });

  it("returns null for undefined input", () => {
    expect(giftImageUrl(undefined)).toBeNull();
  });

  it("returns null for empty and whitespace-only strings", () => {
    expect(giftImageUrl("")).toBeNull();
    expect(giftImageUrl("   ")).toBeNull();
  });

  it("returns null for the admin 'pending' placeholder", () => {
    expect(giftImageUrl("pending")).toBeNull();
    expect(giftImageUrl("PENDING")).toBeNull();
    expect(giftImageUrl("  pending  ")).toBeNull();
  });

  it("constructs a gift-layers URL from a key", () => {
    const result = giftImageUrl("gifts/abc/base.png");
    expect(result).toContain("/storage/v1/object/gift-layers/");
    expect(result).toContain("gifts/abc/base.png");
  });

  it("proxies absolute gift URLs through the media proxy", () => {
    expect(giftImageUrl("https://example.com/gift.png")).toBe(
      "/api/v1/media/proxy?url=https%3A%2F%2Fexample.com%2Fgift.png",
    );
  });
});

describe("getPublicUrl", () => {
  it("returns object with publicUrl", () => {
    const result = getPublicUrl("bucket", "key.jpg");
    expect(result).toHaveProperty("publicUrl");
    expect(result.publicUrl).toContain("key.jpg");
  });

  it("returns empty string for null key", () => {
    const result = getPublicUrl("bucket", null as any);
    expect(result.publicUrl).toBe("");
  });
});

describe("uploadFile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uploads file and returns path", async () => {
    mockFetch.mockResolvedValue({ ok: true });
    const file = new File(["test"], "test.jpg", { type: "image/jpeg" });

    const result = await uploadFile("content", "user1/file.jpg", file);
    expect(result.path).toBe("user1/file.jpg");
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("throws on upload failure", async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 500, json: () => Promise.resolve({ error: "Server error" }) });
    const file = new File(["test"], "test.jpg", { type: "image/jpeg" });

    await expect(uploadFile("content", "key", file)).rejects.toThrow("Server error");
  });

  it("includes auth header when token provided", async () => {
    mockFetch.mockResolvedValue({ ok: true });
    const file = new File(["test"], "test.jpg", { type: "image/jpeg" });

    await uploadFile("content", "key", file, "my-token");
    const [, options] = mockFetch.mock.calls[0];
    expect(options.headers["Authorization"]).toBe("Bearer my-token");
  });

  it("strips leading slashes from key", async () => {
    mockFetch.mockResolvedValue({ ok: true });
    const file = new File(["test"], "test.jpg", { type: "image/jpeg" });

    await uploadFile("content", "/leading/key.jpg", file);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("appends extra multipart fields such as video_edit", async () => {
    mockFetch.mockResolvedValue({ ok: true });
    const file = new File(["v"], "clip.mp4", { type: "video/mp4" });
    const edit = JSON.stringify({ start: 1, end: 2 });

    await uploadFile("content", "u/clip.mp4", file, undefined, false, undefined, undefined, {
      video_edit: edit,
    });

    const body = mockFetch.mock.calls[0][1].body as FormData;
    expect(body.get("video_edit")).toBe(edit);
    expect(body.get("bucket")).toBe("content");
  });
});

describe("removeFile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("removes file successfully", async () => {
    mockFetch.mockResolvedValue({ ok: true });
    await removeFile("bucket", "key.jpg");
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url] = mockFetch.mock.calls[0];
    expect(url).toContain(encodeURIComponent("bucket"));
    expect(url).toContain(encodeURIComponent("key.jpg"));
  });

  it("does not throw on 404", async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 404 });
    await expect(removeFile("bucket", "missing.jpg")).resolves.toBeUndefined();
  });

  it("throws on other errors", async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 500, json: () => Promise.resolve({ error: "fail" }) });
    await expect(removeFile("bucket", "key")).rejects.toThrow("fail");
  });

  it("includes auth header when token provided", async () => {
    mockFetch.mockResolvedValue({ ok: true });
    await removeFile("bucket", "key", "token-123");
    const [, options] = mockFetch.mock.calls[0];
    expect(options.headers["Authorization"]).toBe("Bearer token-123");
  });
});
