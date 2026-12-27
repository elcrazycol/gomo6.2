import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TransferDialog } from "./TransferDialog";

const { getSession, fetchMock, toastSuccess, toastError } = vi.hoisted(() => ({
  getSession: vi.fn(),
  fetchMock: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/integrations/api/compat", () => ({
  api: { auth: { getSession } },
}));
vi.mock("sonner", () => ({
  toast: { success: toastSuccess, error: toastError },
}));
vi.mock("@/components/UserAvatar", () => ({
  UserAvatar: ({ alt }: { alt?: string }) => <span data-testid="transfer-avatar">{alt}</span>,
}));
vi.mock("motion/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("motion/react")>();
  return { ...actual, useReducedMotion: () => true };
});

const alice = {
  id: "u-alice",
  username: "alice",
  display_name: "Alice",
  avatar_url: "u/alice.png",
  wallet_address: "GM6-ALIC-E001",
};

function setup(transferResponse: unknown = { success: true, data: { recipient_username: "alice", amount: 25 } }) {
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.startsWith("/api/v1/drops/users/search")) {
      return { json: async () => ({ success: true, data: [alice] }) };
    }
    if (url === "/api/v1/drops/transfer") {
      return { json: async () => transferResponse };
    }
    return { json: async () => ({ success: true, data: [] }) };
  });
}

function renderDialog() {
  const onOpenChange = vi.fn();
  const onSuccess = vi.fn();
  render(
    <TransferDialog
      open
      onOpenChange={onOpenChange}
      currentBalance={119}
      onSuccess={onSuccess}
    />,
  );
  return { onOpenChange, onSuccess };
}

async function findAndPickRecipient(query = "ali") {
  const search = screen.getByLabelText("Поиск получателя");
  fireEvent.change(search, { target: { value: query } });
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
    expect.stringContaining(`/api/v1/drops/users/search?q=${query.replace(/^@+/, "")}`),
    expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer token" }) }),
  ));
  const result = await screen.findByRole("button", { name: /Alice/ });
  fireEvent.click(result);
}

describe("TransferDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSession.mockResolvedValue({ data: { session: { access_token: "token" } } });
    setup();
    vi.stubGlobal("fetch", fetchMock);
  });

  it("starts with only the recipient picker", () => {
    renderDialog();
    expect(screen.getByText("Кому отправить")).toBeInTheDocument();
    expect(screen.getByLabelText("Поиск получателя")).toBeInTheDocument();
    expect(screen.queryByLabelText("Сумма перевода")).not.toBeInTheDocument();
    expect(screen.getByText("Найдите получателя")).toBeInTheDocument();
  });

  it("searches users (stripping @) and moves to the centred amount step", async () => {
    renderDialog();
    const search = screen.getByLabelText("Поиск получателя");
    fireEvent.change(search, { target: { value: "@ali" } });

    const result = await screen.findByRole("button", { name: /Alice/ });
    expect(result).toHaveTextContent("@alice");
    expect(result).toHaveTextContent("GM6-ALIC-E001");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/drops/users/search?q=ali",
      expect.anything(),
    );

    fireEvent.click(result);
    const amountInput = await screen.findByLabelText("Сумма перевода");
    expect(amountInput).toBeInTheDocument();
    expect(screen.queryByLabelText("Поиск получателя")).not.toBeInTheDocument();
    expect(screen.getByText("@alice")).toBeInTheDocument();
    expect(screen.getByText("Доступно: 119 дропсов")).toBeInTheDocument();
  });

  it("sends from the amount step and reports success", async () => {
    const { onSuccess, onOpenChange } = renderDialog();
    await findAndPickRecipient();
    const input = await screen.findByLabelText("Сумма перевода");
    const submit = screen.getByRole("button", { name: "Отправить" });
    expect(submit).toBeDisabled();

    fireEvent.change(input, { target: { value: "25" } });
    expect(submit).not.toBeDisabled();
    fireEvent.click(submit);

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/drops/transfer",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ recipient_username: "alice", amount: 25 }),
      }),
    );
    expect(toastSuccess).toHaveBeenCalledWith("Отправлено 25 дропсов @alice");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("blocks an amount above the available balance", async () => {
    renderDialog();
    await findAndPickRecipient();
    const input = await screen.findByLabelText("Сумма перевода");
    fireEvent.change(input, { target: { value: "150" } });
    expect(screen.getByRole("alert")).toHaveTextContent("Недостаточно дропсов");
    expect(screen.getByRole("button", { name: "Отправить" })).toBeDisabled();
    expect(fetchMock).not.toHaveBeenCalledWith("/api/v1/drops/transfer", expect.anything());
  });

  it("shows a server-side error and stays on the amount step", async () => {
    setup({ success: false, error: "Insufficient drops" });
    const { onSuccess } = renderDialog();
    await findAndPickRecipient();
    const input = await screen.findByLabelText("Сумма перевода");
    fireEvent.change(input, { target: { value: "25" } });
    fireEvent.click(screen.getByRole("button", { name: "Отправить" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Недостаточно дропсов");
    expect(toastError).toHaveBeenCalledWith("Недостаточно дропсов");
    expect(onSuccess).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Сумма перевода")).toBeInTheDocument();
  });

  it("goes back to the recipient step preserving the search", async () => {
    renderDialog();
    await findAndPickRecipient();
    await screen.findByLabelText("Сумма перевода");
    fireEvent.click(screen.getByRole("button", { name: "Назад к выбору получателя" }));
    const search = await screen.findByLabelText("Поиск получателя");
    expect(search).toHaveValue("ali");
    expect(await screen.findByRole("button", { name: /Alice/ })).toBeInTheDocument();
  });

  it("shows an empty state when nobody matches", async () => {
    setup();
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/v1/drops/users/search")) {
        return { json: async () => ({ success: true, data: [] }) };
      }
      return { json: async () => ({ success: true, data: [] }) };
    });
    renderDialog();
    fireEvent.change(screen.getByLabelText("Поиск получателя"), { target: { value: "zzz" } });
    expect(await screen.findByText("Никого не нашли")).toBeInTheDocument();
  });
});
