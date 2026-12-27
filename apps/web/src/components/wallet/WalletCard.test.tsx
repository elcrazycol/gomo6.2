import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { WalletCard } from "./WalletCard";

const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { success: toastSuccess, error: toastError },
}));

vi.mock("@/components/UserAvatar", () => ({
  UserAvatar: ({ alt }: { alt?: string }) => <span data-testid="wallet-avatar">{alt}</span>,
}));

vi.mock("motion/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("motion/react")>();
  return { ...actual, useReducedMotion: () => true };
});

function renderCard() {
  return render(
    <WalletCard
      balance={119}
      address="GM6-GIEJ-BRE8"
      user={{ id: "u1", username: "demo", display_name: "Демо Аккаунт", avatar_url: null }}
    />,
  );
}

describe("WalletCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders the gpay front with the balance and has no flip control", () => {
    renderCard();
    const card = screen.getByTestId("wallet-card");
    expect(card).toHaveAttribute("data-flipped", "false");
    expect(screen.getByText("@demo")).toBeInTheDocument();
    expect(screen.getByTestId("wallet-card-balance")).toHaveTextContent(/119\s*дропсов/);
    expect(document.querySelector(".wallet-card-flip-hint")).not.toBeInTheDocument();
    expect(document.querySelector(".wallet-card-magstripe")).not.toBeInTheDocument();
    expect(document.querySelector(".wallet-card-signature")).not.toBeInTheDocument();
    expect(screen.queryByText("gpay wallet")).not.toBeInTheDocument();
  });

  it("flips on a simple tap and shows the wallet code on the card itself", () => {
    renderCard();
    const card = screen.getByTestId("wallet-card");
    fireEvent.click(card);
    expect(card).toHaveAttribute("data-flipped", "true");
    expect(screen.getByTestId("wallet-card-address")).toHaveTextContent("GM6-GIEJ-BRE8");
    expect(screen.getByText("Код кошелька")).toBeInTheDocument();
    expect(screen.queryByText("Кошелёк")).not.toBeInTheDocument();

    fireEvent.click(card);
    expect(card).toHaveAttribute("data-flipped", "false");
  });

  it("copies the wallet code from the back without flipping the card back", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    renderCard();
    const card = screen.getByTestId("wallet-card");
    fireEvent.click(card);
    fireEvent.click(screen.getByRole("button", { name: "Скопировать код кошелька" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("GM6-GIEJ-BRE8"));
    expect(toastSuccess).toHaveBeenCalledWith("Код кошелька скопирован");
    expect(card).toHaveAttribute("data-flipped", "true");
  });

  it("lets the card be dragged freely and springs back without flipping", async () => {
    renderCard();
    const card = screen.getByTestId("wallet-card");
    fireEvent.pointerDown(card, {
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      clientX: 100,
      clientY: 100,
    });
    fireEvent.pointerMove(card, {
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      clientX: 190,
      clientY: 55,
    });
    await waitFor(() => expect(card.style.transform).toMatch(/rotateY\(11\.70?0*/));
    expect(card.style.transform).toMatch(/rotateX\(4\.95/);
    expect(card.style.transform).toContain("perspective(1000px)");
    expect(card.style.transform).not.toContain("translate");
    expect(card).toHaveAttribute("data-flipped", "false");
    const sticker = document.querySelector<HTMLElement>(".drops-card-sticker")!;
    await waitFor(() => {
      expect(sticker.style.getPropertyValue("--holo-angle")).not.toBe("112deg");
      expect(sticker.style.getPropertyValue("--holo-x")).not.toBe("50%");
      expect(card.style.getPropertyValue("--glare-x")).not.toBe("50%");
    });

    fireEvent.pointerUp(card, {
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      clientX: 190,
      clientY: 55,
    });
    await waitFor(() => {
      expect(card.style.transform).not.toContain("rotateY");
      expect(card.style.transform).not.toContain("rotateX");
    });
    expect(card).toHaveAttribute("data-flipped", "false");
  });
});
