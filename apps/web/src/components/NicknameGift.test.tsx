import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { NicknameGift } from "./NicknameGift";

vi.mock("@/components/GiftDetailModal", () => ({
  GiftDetailModal: ({ giftId, open }: { giftId: string; open: boolean }) =>
    open ? <div data-testid="gift-detail-modal">{giftId}</div> : null,
}));

vi.mock("@/utils/storage", () => ({
  giftImageUrl: (key?: string | null) => key || null,
  storageUrl: (_bucket: string, key?: string | null) => key || null,
}));

describe("NicknameGift", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("opens the shared gift detail modal on click without bubbling to the nickname link", () => {
    const parentClick = vi.fn();
    render(
      <div onClick={parentClick}>
        <NicknameGift
          gift={{
            id: "rec-1",
            gift_id: "cat-1",
            gift_name: "Подарок",
            gift_image_url: "gifts/base.png",
            is_upgraded: true,
            gift_layer_image_url: "gifts/model.png",
          }}
        />
      </div>,
    );

    fireEvent.click(screen.getByTestId("nickname-gift"));

    expect(parentClick).not.toHaveBeenCalled();
    expect(screen.getByTestId("gift-detail-modal")).toHaveTextContent("rec-1");
  });
});
