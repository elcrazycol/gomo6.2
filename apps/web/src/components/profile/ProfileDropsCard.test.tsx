import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ProfileDropsCard } from "./ProfileDropsCard";

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));
vi.mock("@/integrations/api/client", () => ({
  apiClient: { request: requestMock },
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("motion/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("motion/react")>();
  return { ...actual, useReducedMotion: () => true };
});

vi.mock("@/components/UserAvatar", () => ({
  UserAvatar: ({ src, alt }: { src?: string | null; alt?: string }) => (
    <span data-testid="card-avatar" data-src={src ?? ""} role="img" aria-label={alt} />
  ),
}));

vi.mock("@/components/CurrencyIcon", () => ({
  CurrencyIcon: () => <span data-testid="drops-icon" />,
}));

function rect(x: number, y: number, width: number, height: number): DOMRect {
  return {
    x,
    y,
    width,
    height,
    top: y,
    left: x,
    right: x + width,
    bottom: y + height,
    toJSON: () => ({}),
  } as DOMRect;
}

function renderCard() {
  return render(
    <ProfileDropsCard
      balance={129}
      username="demo"
      avatarUrl="avatars/demo.png"
      userId="u1"
    />,
  );
}

describe("ProfileDropsCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders the drops balance as a clickable button", () => {
    renderCard();
    const trigger = screen.getByRole("button", { name: "Баланс: 129 дропсов" });
    expect(trigger).toHaveAttribute("title", "Баланс дропсов");
    expect(trigger).toHaveAttribute("aria-haspopup", "dialog");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveTextContent(/129\s*дропсов/);
  });

  it("unfolds the balance into the gpay card with the avatar sticker and username", async () => {
    renderCard();
    const trigger = screen.getByRole("button", { name: "Баланс: 129 дропсов" });
    vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(rect(140, 250, 121, 24));

    fireEvent.click(trigger);

    const dialog = await screen.findByRole("dialog", { name: "Карта gpay @demo" });
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(dialog).toHaveTextContent("gpay");
    expect(dialog).toHaveTextContent("@demo");
    const avatar = screen.getByTestId("card-avatar");
    expect(avatar).toHaveAttribute("data-src", "avatars/demo.png");
    expect(avatar).toHaveAttribute("aria-label", "Аватар @demo");
    expect(dialog.querySelector(".drops-card-sticker-anchor")).toBeInTheDocument();
    expect(dialog.querySelector(".drops-card-sticker-foil")).toBeInTheDocument();
  });

  it("closes from any tap outside the card and from Escape, with no close button", async () => {
    renderCard();
    const trigger = screen.getByRole("button", { name: "Баланс: 129 дропсов" });
    vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(rect(140, 250, 121, 24));

    fireEvent.click(trigger);
    await screen.findByRole("dialog");
    expect(screen.queryByRole("button", { name: "Закрыть карту" })).not.toBeInTheDocument();
    fireEvent.click(document.querySelector(".drops-card-backdrop")!);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await waitFor(() => expect(trigger).toHaveFocus());

    fireEvent.click(trigger);
    await screen.findByRole("dialog");
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("shows the card balance on the card", async () => {
    renderCard();
    const trigger = screen.getByRole("button", { name: "Баланс: 129 дропсов" });
    vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(rect(140, 250, 121, 24));
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.querySelector(".drops-card-balance")).toHaveTextContent(/129\s*дропсов/);
  });

  it("lands a swiped cheque amount on the card and updates its balance", async () => {
    requestMock.mockImplementation((path: string) => {
      if (path === "/api/v1/drops/wallet") {
        return Promise.resolve({ success: true, data: { address: "x", balance: 0, drops: 100 } });
      }
      if (path === "/api/v1/drops/transfer") {
        return Promise.resolve({
          success: true,
          data: {
            transaction_id: "tx-1",
            amount: 25,
            recipient_username: "demo",
            balance_after: 75,
          },
        });
      }
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    render(
      <ProfileDropsCard
        balance={129}
        username="demo"
        avatarUrl="avatars/demo.png"
        userId="u1"
        isOwnProfile={false}
        viewerUserId="viewer-1"
      />,
    );
    const trigger = screen.getByRole("button", { name: "Баланс: 129 дропсов" });
    vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(rect(140, 250, 121, 24));
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(screen.getByText("У вас: 100 дропсов")).toBeInTheDocument());

    fireEvent.change(screen.getByTestId("drops-cheque-input"), { target: { value: "25" } });
    fireEvent.click(screen.getByTestId("drops-cheque"));
    const leaf = screen.getByTestId("drops-cheque");
    fireEvent.pointerDown(leaf, { pointerId: 1, pointerType: "mouse", button: 0, clientX: 200, clientY: 500 });
    fireEvent.pointerMove(leaf, { pointerId: 1, pointerType: "mouse", button: 0, clientX: 200, clientY: 360 });
    fireEvent.pointerUp(leaf, { pointerId: 1, pointerType: "mouse", button: 0, clientX: 200, clientY: 360 });

    await waitFor(() =>
      expect(dialog.querySelector(".drops-card-balance")).toHaveTextContent(/154\s*дропса/),
    );
  });

  it("credits a transfer only once when a realtime balance push arrives before landing", async () => {
    let resolveTransfer: (value: unknown) => void = () => {};
    const transferPromise = new Promise((resolve) => {
      resolveTransfer = resolve;
    });
    requestMock.mockImplementation((path: string) => {
      if (path === "/api/v1/drops/wallet") {
        return Promise.resolve({ success: true, data: { address: "x", balance: 0, drops: 100 } });
      }
      if (path === "/api/v1/drops/transfer") return transferPromise;
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    const props = {
      balance: 129,
      username: "demo",
      avatarUrl: "avatars/demo.png",
      userId: "u1",
      isOwnProfile: false,
      viewerUserId: "viewer-1",
    };
    const view = render(<ProfileDropsCard {...props} />);
    const trigger = screen.getByRole("button", { name: "Баланс: 129 дропсов" });
    vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(rect(140, 250, 121, 24));
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(screen.getByText("У вас: 100 дропсов")).toBeInTheDocument());

    fireEvent.change(screen.getByTestId("drops-cheque-input"), { target: { value: "5" } });
    fireEvent.click(screen.getByTestId("drops-cheque"));
    const leaf = screen.getByTestId("drops-cheque");
    fireEvent.pointerDown(leaf, { pointerId: 1, pointerType: "mouse", button: 0, clientX: 200, clientY: 500 });
    fireEvent.pointerMove(leaf, { pointerId: 1, pointerType: "mouse", button: 0, clientX: 200, clientY: 360 });
    fireEvent.pointerUp(leaf, { pointerId: 1, pointerType: "mouse", button: 0, clientX: 200, clientY: 360 });
    await waitFor(() =>
      expect(requestMock).toHaveBeenCalledWith(
        "/api/v1/drops/transfer",
        expect.objectContaining({ method: "POST" }),
      ),
    );

    // The recipient's summary arrives over realtime before the flight lands.
    view.rerender(<ProfileDropsCard {...props} balance={134} />);
    resolveTransfer({
      success: true,
      data: { transaction_id: "tx-2", amount: 5, recipient_username: "demo", balance_after: 95 },
    });

    await waitFor(() =>
      expect(dialog.querySelector(".drops-card-balance")).toHaveTextContent(/134\s*дропса/),
    );
    expect(dialog.querySelector(".drops-card-balance")?.textContent).not.toContain("139");
  });

  it("tilts the card while dragged and returns upright on release", async () => {
    renderCard();
    const trigger = screen.getByRole("button", { name: "Баланс: 129 дропсов" });
    vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(rect(140, 250, 121, 24));
    fireEvent.click(trigger);

    const dialog = await screen.findByRole("dialog");
    const card = dialog.querySelector<HTMLElement>(".drops-card")!;
    const sticker = dialog.querySelector<HTMLElement>(".drops-card-sticker")!;

    fireEvent.pointerDown(card, { pointerId: 1, pointerType: "mouse", button: 0, clientX: 200, clientY: 180 });
    fireEvent.pointerMove(card, { pointerId: 1, pointerType: "mouse", button: 0, clientX: 280, clientY: 130 });

    await waitFor(() => expect(card.style.transform).toContain("rotateY(10.4deg)"));
    expect(card.style.transform).toContain("rotateX(5.5deg)");
    await waitFor(() => {
      expect(sticker.style.getPropertyValue("--holo-angle")).not.toBe("112deg");
      expect(sticker.style.getPropertyValue("--holo-x")).not.toBe("50%");
    });

    fireEvent.pointerUp(card, { pointerId: 1, pointerType: "mouse", button: 0, clientX: 280, clientY: 130 });

    await waitFor(() => {
      expect(card.style.transform).not.toContain("rotateY");
      expect(sticker.style.getPropertyValue("--holo-angle")).toBe("112deg");
    });
  });
});
