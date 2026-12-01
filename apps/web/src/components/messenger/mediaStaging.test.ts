import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  ALLOWED_UPLOAD_EXTENSIONS,
  MAX_UPLOAD_BYTES,
  detectAttachmentType,
  formatClipDuration,
  validatePickedFiles,
} from "./mediaStaging";

const { mockToast } = vi.hoisted(() => ({ mockToast: { error: vi.fn() } }));
vi.mock("sonner", () => ({ toast: mockToast }));

function makeFile(name: string, type = "", size = 1024): File {
  const file = new File([new Uint8Array(Math.min(size, 64))], name, { type });
  // jsdom's File is read-only for `size`; override it for the size checks.
  Object.defineProperty(file, "size", { value: size });
  return file;
}

beforeEach(() => {
  mockToast.error.mockClear();
});

describe("detectAttachmentType", () => {
  it("maps images, videos, audio and documents", () => {
    expect(detectAttachmentType(makeFile("a.jpg", "image/jpeg"))).toBe("image");
    expect(detectAttachmentType(makeFile("a.mp4", "video/mp4"))).toBe("video");
    expect(detectAttachmentType(makeFile("a.mp3", "audio/mpeg"))).toBe("audio");
    expect(detectAttachmentType(makeFile("a.pdf", "application/pdf"))).toBe("file");
  });

  it("routes GIFs through the video pipeline (server transcodes them)", () => {
    expect(detectAttachmentType(makeFile("a.gif", "image/gif"))).toBe("video");
  });
});

describe("validatePickedFiles", () => {
  it("accepts every allow-listed extension", () => {
    const files = [".jpg", ".mp4", ".mp3", ".pdf", ".docx", ".zip", ".epub"].map((ext) =>
      makeFile(`file${ext}`),
    );
    expect(validatePickedFiles(files)).toHaveLength(files.length);
    expect(mockToast.error).not.toHaveBeenCalled();
  });

  it("rejects a file over 50 MB with a toast", () => {
    const big = makeFile("huge.zip", "application/zip", MAX_UPLOAD_BYTES + 1);
    expect(validatePickedFiles([big])).toHaveLength(0);
    expect(mockToast.error).toHaveBeenCalledWith(expect.stringContaining("50 МБ"));
  });

  it("rejects an unsupported extension with a toast", () => {
    const exe = makeFile("virus.exe", "application/octet-stream");
    expect(validatePickedFiles([exe])).toHaveLength(0);
    expect(mockToast.error).toHaveBeenCalledWith(expect.stringContaining("не поддерживается"));
  });

  it("keeps the accepted subset in order", () => {
    const ok = makeFile("ok.png", "image/png");
    const bad = makeFile("bad.exe");
    expect(validatePickedFiles([ok, bad])).toEqual([ok]);
  });
});

describe("allow-list", () => {
  it("never allows types that could execute in the app origin", () => {
    for (const ext of [".exe", ".html", ".htm", ".svg", ".js", ".wasm"]) {
      expect(ALLOWED_UPLOAD_EXTENSIONS.has(ext)).toBe(false);
    }
  });
});

describe("formatClipDuration", () => {
  it("formats minutes and seconds", () => {
    expect(formatClipDuration(17)).toBe("0:17");
    expect(formatClipDuration(62)).toBe("1:02");
    expect(formatClipDuration(3723)).toBe("1:02:03");
  });

  it("is empty for missing or invalid durations", () => {
    expect(formatClipDuration(undefined)).toBe("");
    expect(formatClipDuration(0)).toBe("");
    expect(formatClipDuration(Number.NaN)).toBe("");
  });
});
