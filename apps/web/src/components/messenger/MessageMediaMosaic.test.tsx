import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MessageMediaMosaic } from "./MessageMediaMosaic";
import type { Attachment } from "./types";

vi.mock("@/utils/storage", () => ({
  storageUrl: (bucket: string, key: string) => `/storage/v1/object/${bucket}/${key}`,
}));
vi.mock("@/integrations/api/client", () => ({
  apiClient: { getToken: () => null, getCSRFToken: () => null },
}));

function photo(index: number, width: number, height: number): Attachment {
  return {
    id: `p${index}`,
    url: `u/photo-${index}.jpg`,
    type: "image",
    name: `photo-${index}.jpg`,
    size: 1000,
    mime: "image/jpeg",
    meta: JSON.stringify({ width, height, preview_key: `u/photo-${index}.jpg.preview.jpg` }),
  };
}

describe("MessageMediaMosaic", () => {
  it("gives two vertical photos a taller, uncropped album", () => {
    // The reported bug: two portrait photos were forced into two squares, so
    // half of each was cut off. Telegram lays them side by side at equal
    // height and lets the album grow.
    const { container } = render(
      <MessageMediaMosaic attachments={[photo(1, 1080, 1440), photo(2, 1080, 1440)]} onOpen={vi.fn()} />,
    );

    const mosaic = container.querySelector(".msg-media-mosaic") as HTMLElement;
    // 3:4 + 3:4 side by side → 1.5 wide box (taller than the old 2:1 strip).
    expect(Number(mosaic.style.aspectRatio)).toBeCloseTo(1.5, 5);

    const tiles = [...container.querySelectorAll<HTMLElement>(".msg-media-mosaic-tile")];
    expect(tiles).toHaveLength(2);
    expect(tiles[0].style.left).toBe("0%");
    expect(tiles[1].style.left).toBe("50%");
    // Full height: the photo is shown whole, not cropped into a square.
    expect(tiles[0].style.top).toBe("0%");
    expect(tiles[0].style.height).toBe("100%");
  });

  it("stacks two wide photos instead of letterboxing them", () => {
    const { container } = render(
      <MessageMediaMosaic attachments={[photo(1, 1600, 900), photo(2, 1600, 900)]} onOpen={vi.fn()} />,
    );

    const tiles = [...container.querySelectorAll<HTMLElement>(".msg-media-mosaic-tile")];
    expect(tiles[0].style.width).toBe("100%");
    expect(tiles[1].style.top).toBe("50%");
  });

  it("renders a ten-photo album as one mosaic", () => {
    const attachments = Array.from({ length: 10 }, (_, index) => photo(index, 1200, 1200));
    const { container } = render(<MessageMediaMosaic attachments={attachments} onOpen={vi.fn()} />);

    expect(container.querySelectorAll(".msg-media-mosaic-tile")).toHaveLength(10);
    expect(container.querySelector(".msg-media-mosaic")).toHaveAttribute("data-count", "10");
  });

  it("opens the tapped tile by its index", () => {
    const onOpen = vi.fn();
    const { container } = render(
      <MessageMediaMosaic attachments={[photo(1, 800, 600), photo(2, 800, 600), photo(3, 800, 600)]} onOpen={onOpen} />,
    );

    (container.querySelectorAll<HTMLButtonElement>(".msg-media-mosaic-tile")[2]).click();
    expect(onOpen).toHaveBeenCalledWith(2);
  });
});
