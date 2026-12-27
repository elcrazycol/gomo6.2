import { useRef, type RefObject } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DropsCheckbook, type DropsCheckbookProps } from "./DropsCheckbook";

const { requestMock, toastError, toastSuccess } = vi.hoisted(() => ({
  requestMock: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock("@/integrations/api/client", () => ({
  apiClient: { request: requestMock },
}));
vi.mock("sonner", () => ({
  toast: { error: toastError, success: toastSuccess },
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

function renderBook(overrides: Partial<DropsCheckbookProps> = {}) {
  const onTransferSuccess = vi.fn();
  function Harness() {
    const targetRef = useRef<HTMLDivElement>(null);
    return (
      <div>
        <div ref={targetRef} data-testid="card-balance">
          card
        </div>
        <DropsCheckbook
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

function swipeUp(leaf: HTMLElement) {
  fireEvent.pointerDown(leaf, {
    pointerId: 1,
    pointerType: "mouse",
    button: 0,
    clientX: 200,
    clientY: 500,
  });
  fireEvent.pointerMove(leaf, {
    pointerId: 1,
    pointerType: "mouse",
    button: 0,
    clientX: 200,
    clientY: 360,
  });
  fireEvent.pointerUp(leaf, {
    pointerId: 1,
    pointerType: "mouse",
    button: 0,
    clientX: 200,
    clientY: 360,
  });
}

describe("DropsCheckbook", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupWallet(100);
  });

  it("tears the cheque on tap and sends it on an upward swipe", async () => {
    const { onTransferSuccess } = renderBook();
    const input = screen.getByTestId("drops-cheque-input");
    const leaf = screen.getByTestId("drops-cheque");
    expect(leaf).toHaveAttribute("data-phase", "attached");
    expect(screen.getByText("Кому: @alice")).toBeInTheDocument();

    await waitFor(() => expect(screen.getByText("У вас: 100 дропсов")).toBeInTheDocument());
    fireEvent.change(input, { target: { value: "25" } });
    fireEvent.click(leaf);
    expect(leaf).toHaveAttribute("data-phase", "torn");
    expect(input).toBeDisabled();
    expect(screen.getByTestId("drops-cheque-hint")).toHaveTextContent("Свайпните чек вверх");

    swipeUp(leaf);

    await waitFor(() => expect(onTransferSuccess).toHaveBeenCalledWith(25));
    expect(requestMock).toHaveBeenCalledWith(
      "/api/v1/drops/transfer",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ recipient_username: "alice", amount: 25 }),
      }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("drops-cheque")).toHaveAttribute("data-phase", "attached");
      expect(screen.getByTestId("drops-cheque-input")).toHaveValue("");
      expect(screen.getByText("У вас: 75 дропсов")).toBeInTheDocument();
    });
  });

  it("asks for an amount before tearing and blocks too-large cheques", async () => {
    renderBook();
    const input = screen.getByTestId("drops-cheque-input");
    const leaf = screen.getByTestId("drops-cheque");

    fireEvent.click(leaf);
    expect(screen.getByTestId("drops-cheque-hint")).toHaveTextContent("Введите сумму");
    expect(leaf).toHaveAttribute("data-phase", "attached");

    await waitFor(() => expect(screen.getByText("У вас: 100 дропсов")).toBeInTheDocument());
    fireEvent.change(input, { target: { value: "150" } });
    fireEvent.click(leaf);
    expect(screen.getByTestId("drops-cheque-hint")).toHaveTextContent("Недостаточно дропсов");
    expect(leaf).toHaveAttribute("data-phase", "attached");
    expect(requestMock).not.toHaveBeenCalledWith("/api/v1/drops/transfer", expect.anything());
  });

  it("blocks transfers on your own card", async () => {
    renderBook({ isOwnProfile: true });
    const leaf = screen.getByTestId("drops-cheque");
    expect(screen.getByText("Кому: @alice (это вы)")).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("drops-cheque-input"), { target: { value: "25" } });
    fireEvent.click(leaf);
    expect(screen.getByTestId("drops-cheque-hint")).toHaveTextContent(
      "Нельзя перевести самому себе",
    );
    expect(leaf).toHaveAttribute("data-phase", "attached");
  });

  it("restores the cheque and reports a server-side transfer failure", async () => {
    setupWallet(100);
    requestMock.mockImplementation((path: string) => {
      if (path === "/api/v1/drops/wallet") {
        return Promise.resolve({ success: true, data: { address: "x", balance: 0, drops: 100 } });
      }
      if (path === "/api/v1/drops/transfer") {
        return Promise.reject(new Error("Insufficient drops"));
      }
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    const { onTransferSuccess } = renderBook();
    fireEvent.change(screen.getByTestId("drops-cheque-input"), { target: { value: "25" } });
    fireEvent.click(screen.getByTestId("drops-cheque"));
    swipeUp(screen.getByTestId("drops-cheque"));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Недостаточно дропсов"));
    expect(onTransferSuccess).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.getByTestId("drops-cheque")).toHaveAttribute("data-phase", "attached");
      expect(screen.getByTestId("drops-cheque-input")).toHaveValue("25");
    });
  });
});
