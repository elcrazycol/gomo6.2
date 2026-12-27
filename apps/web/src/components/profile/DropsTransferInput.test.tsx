import { useRef, type RefObject } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DropsTransferInput, type DropsTransferInputProps } from "./DropsTransferInput";

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));

vi.mock("@/integrations/api/client", () => ({
  apiClient: { request: requestMock },
}));
vi.mock("motion/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("motion/react")>();
  return { ...actual, useReducedMotion: () => true };
});

function setupWallet(drops = 100) {
  requestMock.mockImplementation((path: string) => {
    if (path === "/api/v1/drops/wallet") {
      return Promise.resolve({
        success: true,
        data: { address: "GM6-AAAA-BBBB", balance: 0, drops },
      });
    }
    if (path === "/api/v1/drops/transfer") {
      return Promise.resolve({
        success: true,
        data: {
          transaction_id: "tx-1",
          amount: 25,
          recipient_username: "alice",
          balance_after: drops - 25,
        },
      });
    }
    return Promise.reject(new Error(`unexpected ${path}`));
  });
}

function renderInput(overrides: Partial<DropsTransferInputProps> = {}) {
  const onTransferSuccess = vi.fn();
  function Harness() {
    const targetRef = useRef<HTMLDivElement>(null);
    return (
      <div>
        <div ref={targetRef} data-testid="card-balance">
          card
        </div>
        <DropsTransferInput
          recipientUsername="alice"
          viewerUserId="viewer-1"
          isOwnProfile={false}
          balanceTargetRef={targetRef as RefObject<HTMLElement | null>}
          onTransferSuccess={onTransferSuccess}
          {...overrides}
        />
      </div>
    );
  }
  render(<Harness />);
  return { onTransferSuccess };
}

function swipeUp(pill: HTMLElement) {
  fireEvent.pointerDown(pill, {
    pointerId: 1,
    pointerType: "mouse",
    button: 0,
    clientX: 200,
    clientY: 500,
  });
  fireEvent.pointerMove(pill, {
    pointerId: 1,
    pointerType: "mouse",
    button: 0,
    clientX: 200,
    clientY: 380,
  });
  fireEvent.pointerUp(pill, {
    pointerId: 1,
    pointerType: "mouse",
    button: 0,
    clientX: 200,
    clientY: 380,
  });
}

describe("DropsTransferInput", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupWallet(100);
  });

  it("sends the typed amount on an upward swipe of the pill", async () => {
    const { onTransferSuccess } = renderInput();
    const input = screen.getByTestId("drops-transfer-input");
    const pill = screen.getByTestId("drops-transfer-pill");
    expect(input).toHaveAttribute("placeholder", "Сумма");
    expect(input).toHaveAttribute("aria-label", "Сумма перевода @alice");
    expect(pill).toHaveAttribute("data-phase", "idle");
    expect(await screen.findByTestId("drops-transfer-balance")).toHaveTextContent(
      "У вас: 100 дропсов",
    );

    fireEvent.change(input, { target: { value: "25" } });
    expect(input).toHaveValue("25");
    swipeUp(pill);

    await waitFor(() => expect(onTransferSuccess).toHaveBeenCalledWith(25));
    expect(requestMock).toHaveBeenCalledWith(
      "/api/v1/drops/transfer",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ recipient_username: "alice", amount: 25 }),
      }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("drops-transfer-input")).toHaveValue("");
      expect(screen.getByTestId("drops-transfer-pill")).toHaveAttribute("data-phase", "idle");
      expect(screen.getByTestId("drops-transfer-balance")).toHaveTextContent(
        "У вас: 75 дропсов",
      );
    });
  });

  it("sends when pressing the send button", async () => {
    const { onTransferSuccess } = renderInput();
    const input = screen.getByTestId("drops-transfer-input");
    fireEvent.change(input, { target: { value: "25" } });
    fireEvent.click(screen.getByRole("button", { name: "Отправить дропсы @alice" }));
    await waitFor(() => expect(onTransferSuccess).toHaveBeenCalledWith(25));
    expect(requestMock).toHaveBeenCalledWith(
      "/api/v1/drops/transfer",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ recipient_username: "alice", amount: 25 }),
      }),
    );
  });

  it("sends on Enter as well", async () => {
    const { onTransferSuccess } = renderInput();
    const input = screen.getByTestId("drops-transfer-input");
    fireEvent.change(input, { target: { value: "25" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(onTransferSuccess).toHaveBeenCalledWith(25));
  });

  it("shows a short error for an empty amount or insufficient balance", async () => {
    renderInput();
    const input = screen.getByTestId("drops-transfer-input");
    const pill = screen.getByTestId("drops-transfer-pill");

    swipeUp(pill);
    expect(await screen.findByTestId("drops-transfer-error")).toHaveTextContent("Введите сумму");
    expect(requestMock).not.toHaveBeenCalledWith("/api/v1/drops/transfer", expect.anything());

    fireEvent.change(input, { target: { value: "150" } });
    swipeUp(pill);
    expect(await screen.findByTestId("drops-transfer-error")).toHaveTextContent("Недостаточно дропсов");
    expect(pill).toHaveAttribute("data-phase", "idle");
  });

  it("blocks transfers on your own card", async () => {
    renderInput({ isOwnProfile: true });
    fireEvent.change(screen.getByTestId("drops-transfer-input"), { target: { value: "25" } });
    swipeUp(screen.getByTestId("drops-transfer-pill"));
    expect(await screen.findByTestId("drops-transfer-error")).toHaveTextContent(
      "Нельзя перевести самому себе",
    );
    expect(requestMock).not.toHaveBeenCalledWith("/api/v1/drops/transfer", expect.anything());
  });

  it("restores the pill, keeps the amount and reports a server failure", async () => {
    requestMock.mockImplementation((path: string) => {
      if (path === "/api/v1/drops/wallet") {
        return Promise.resolve({ success: true, data: { address: "x", balance: 0, drops: 100 } });
      }
      if (path === "/api/v1/drops/transfer") {
        return Promise.reject(new Error("Insufficient drops"));
      }
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    const { onTransferSuccess } = renderInput();
    fireEvent.change(screen.getByTestId("drops-transfer-input"), { target: { value: "25" } });
    swipeUp(screen.getByTestId("drops-transfer-pill"));

    expect(await screen.findByTestId("drops-transfer-error")).toHaveTextContent("Недостаточно дропсов");
    expect(onTransferSuccess).not.toHaveBeenCalled();
    expect(screen.getByTestId("drops-transfer-input")).toHaveValue("25");
    expect(screen.getByTestId("drops-transfer-pill")).toHaveAttribute("data-phase", "idle");
  });

  it("springs back without sending when the swipe is too short", async () => {
    renderInput();
    fireEvent.change(screen.getByTestId("drops-transfer-input"), { target: { value: "25" } });
    const pill = screen.getByTestId("drops-transfer-pill");
    fireEvent.pointerDown(pill, { pointerId: 1, pointerType: "mouse", button: 0, clientX: 200, clientY: 500 });
    fireEvent.pointerMove(pill, { pointerId: 1, pointerType: "mouse", button: 0, clientX: 200, clientY: 492 });
    fireEvent.pointerUp(pill, { pointerId: 1, pointerType: "mouse", button: 0, clientX: 200, clientY: 492 });
    expect(pill).toHaveAttribute("data-phase", "idle");
    expect(requestMock).not.toHaveBeenCalledWith("/api/v1/drops/transfer", expect.anything());
  });
});
