import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { GiftLinkPreview } from "./GiftLinkPreview";

const mockUseGiftDetailByRecord = vi.fn();

vi.mock("@/hooks/useGiftDetailData", () => ({
  useGiftDetailByRecord: (...args: unknown[]) => mockUseGiftDetailByRecord(...args),
}));

vi.mock("@/utils/storage", () => ({
  storageUrl: (_bucket: string, keyOrUrl?: string | null) => keyOrUrl || null,
  giftImageUrl: (keyOrUrl?: string | null) => keyOrUrl || null,
}));

vi.mock("@/components/GiftDetailModal", () => ({
  GiftDetailModal: ({ giftId, open }: { giftId: string; open: boolean }) =>
    open ? <div data-testid="gift-detail-modal">{giftId}</div> : null,
}));

describe("GiftLinkPreview", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders the compact gift preview and opens the overlay on Посмотреть", () => {
    mockUseGiftDetailByRecord.mockReturnValue({
      isLoading: false,
      data: {
        id: "rec-1",
        gift_id: "cat-1",
        recipient_id: "u-1",
        is_anonymous: false,
        created_at: "2026-01-01T00:00:00Z",
        is_upgraded: true,
        gift_name: "Подарок",
        gift_layer_name: "Illuminaughty",
        gift_layer_image_url: "gifts/model.png",
        backdrop: {
          name: "Platinum",
          center_color: "#EEF1F6",
          edge_color: "#9AA4B8",
          pattern_color: "#FFFFFF",
          text_color: "#141822",
        },
      },
    });

    render(<GiftLinkPreview giftId="rec-1" />);

    expect(screen.getByText("Подарок")).toBeInTheDocument();
    expect(screen.getByText("Illuminaughty")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Посмотреть" }));
    expect(screen.getByTestId("gift-detail-modal")).toHaveTextContent("rec-1");
  });

  it("renders nothing when the gift cannot be resolved", () => {
    mockUseGiftDetailByRecord.mockReturnValue({ isLoading: false, data: null });
    const { container } = render(<GiftLinkPreview giftId="missing" />);
    expect(container).toBeEmptyDOMElement();
  });
});
