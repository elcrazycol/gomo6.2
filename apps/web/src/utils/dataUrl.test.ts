import { describe, expect, it, vi } from "vitest";
import { dataUrlExtension, dataUrlToBlob } from "./dataUrl";

// jsdom's Blob has no arrayBuffer()/text(); FileReader is the portable reader.
function readBytes(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

function readText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

// A 1×1 transparent PNG.
const PNG_BASE64 =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("dataUrlToBlob", () => {
  it("decodes a base64 image without touching the network", async () => {
    // The production CSP forbids `connect-src data:`, so a fetch-based
    // conversion threw "Не удалось сохранить фото" for every edited photo.
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const blob = dataUrlToBlob(PNG_BASE64);
      expect(blob.type).toBe("image/png");
      expect(blob.size).toBeGreaterThan(50);
      // The PNG magic bytes survive the round trip.
      const head = (await readBytes(blob)).slice(0, 8);
      expect([...head]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("decodes a percent-encoded payload", async () => {
    const blob = dataUrlToBlob("data:text/plain,hello%20world");
    expect(blob.type).toBe("text/plain");
    expect(await readText(blob)).toBe("hello world");
  });

  it("falls back to a binary MIME type when the header is empty", () => {
    expect(dataUrlToBlob("data:,abc").type).toBe("application/octet-stream");
  });

  it("rejects strings that are not data URLs", () => {
    expect(() => dataUrlToBlob("blob:http://localhost/abc")).toThrow("Not a data URL");
    expect(() => dataUrlToBlob("https://example.com/a.png")).toThrow("Not a data URL");
    expect(() => dataUrlToBlob("data:image/png;base64")).toThrow("Malformed data URL");
  });
});

describe("dataUrlExtension", () => {
  it("maps the common image types", () => {
    expect(dataUrlExtension("data:image/png;base64,AAAA")).toBe("png");
    expect(dataUrlExtension("data:image/jpeg;base64,AAAA")).toBe("jpg");
    expect(dataUrlExtension("data:image/webp;base64,AAAA")).toBe("webp");
    expect(dataUrlExtension("data:image/gif;base64,AAAA")).toBe("gif");
    expect(dataUrlExtension("data:image/avif;base64,AAAA")).toBe("avif");
    expect(dataUrlExtension("data:image/svg+xml,<svg/>")).toBe("png");
  });
});
