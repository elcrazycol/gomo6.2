import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import Wallet from "./Wallet";

const { getSession, fetchMock, toastSuccess, toastError } = vi.hoisted(() => ({
  getSession: vi.fn(),
  fetchMock: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/integrations/api/compat", () => ({
  api: { auth: { getSession } },
}));
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: "u1", username: "demo", display_name: "Демо Аккаунт", avatar_url: null },
    isLoading: false,
    isAuthenticated: true,
    error: null,
    refetch: vi.fn(),
    invalidateAuth: vi.fn(),
  }),
}));
vi.mock("sonner", () => ({
  toast: { success: toastSuccess, error: toastError },
}));
vi.mock("@/components/profile/qr/useQrDataUrl", () => ({
  useQrDataUrl: () => "data:image/png;base64,QR",
}));
vi.mock("@/components/UserAvatar", () => ({
  UserAvatar: ({ alt }: { alt?: string }) => <span data-testid="wallet-avatar">{alt}</span>,
}));
vi.mock("@/components/TransferDialog", () => ({
  TransferDialog: ({ open }: { open: boolean }) =>
    open ? <div role="dialog">Отправить дропсы</div> : null,
}));
vi.mock("@/components/TransactionDetail", () => ({
  TransactionDetail: () => null,
}));
vi.mock("motion/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("motion/react")>();
  return { ...actual, useReducedMotion: () => true };
});

const transactions = [
  {
    id: "tx-1",
    type: "transfer_receive",
    currency: "drops",
    amount: 5,
    balance_after: 119,
    description: "За кофе",
    created_at: new Date().toISOString(),
  },
  {
    id: "tx-2",
    type: "transfer_send",
    currency: "drops",
    amount: -1,
    balance_after: 114,
    description: "",
    created_at: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
  },
];

function setupFetch() {
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === "/api/v1/drops/wallet") {
      return {
        json: async () => ({
          success: true,
          data: { address: "GM6-GIEJ-BRE8", balance: 0, drops: 119 },
        }),
      };
    }
    if (url.startsWith("/api/v1/drops/history")) {
      return { json: async () => ({ success: true, data: transactions }) };
    }
    return { json: async () => ({ success: true, data: [] }) };
  });
}

describe("Wallet page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSession.mockResolvedValue({ data: { session: { access_token: "token" } } });
    setupFetch();
    vi.stubGlobal("fetch", fetchMock);
  });

  it("shows the gpay header, card, receive/send actions and grouped history", async () => {
    render(<Wallet />);

    expect(screen.getByRole("heading", { name: "gpay" })).toBeInTheDocument();
    expect(screen.queryByText("Баланс дропсов и история операций")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Получить" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Отправить" })).toBeInTheDocument();

    await waitFor(() =>
      expect(screen.getByTestId("wallet-card-balance")).toHaveTextContent(/119\s*дропсов/),
    );
    await waitFor(() => expect(screen.getAllByTestId("wallet-tx-row")).toHaveLength(2));
    expect(screen.getByText("Сегодня")).toBeInTheDocument();
    expect(screen.getByText("Вчера")).toBeInTheDocument();
    expect(screen.getAllByTestId("wallet-tx-row")[0]).toHaveTextContent("Получено");
    expect(screen.getAllByTestId("wallet-tx-row")[0]).toHaveTextContent("+5");
    expect(screen.getAllByTestId("wallet-tx-row")[0]).toHaveTextContent("За кофе");
    expect(screen.getAllByTestId("wallet-tx-row")[1]).toHaveTextContent("Отправлено");
    expect(screen.getAllByTestId("wallet-tx-row")[1]).toHaveTextContent("-1");
  });

  it("refetches history with the selected filter", async () => {
    render(<Wallet />);
    await waitFor(() => expect(screen.getAllByTestId("wallet-tx-row")).toHaveLength(2));
    fireEvent.click(screen.getByRole("tab", { name: "Получено" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining("/api/v1/drops/history?currency=drops&limit=50&type=transfer_receive"),
        expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer token" }) }),
      ),
    );
  });

  it("opens the receive dialog with the wallet QR and code", async () => {
    render(<Wallet />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Получить" })).toBeInTheDocument());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/v1/drops/wallet", expect.anything()));
    fireEvent.click(screen.getByRole("button", { name: "Получить" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent("Получить дропсы");
    expect(screen.getByAltText("QR-код кошелька")).toHaveAttribute("src", "data:image/png;base64,QR");
    expect(screen.getByRole("dialog")).toHaveTextContent("GM6-GIEJ-BRE8");
  });

  it("opens the transfer dialog from the send button", async () => {
    render(<Wallet />);
    fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent("Отправить дропсы");
  });
});
