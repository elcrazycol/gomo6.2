import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EmojiPackData } from "@/contexts/EmojiDataContext";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  packData: {
    ownedPacks: [] as EmojiPackData[],
    subscribedPacks: [] as EmojiPackData[],
    isLoading: false,
  },
}));

vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return { ...actual, useNavigate: () => mocks.navigate };
});

vi.mock("@/lib/assetPacks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/assetPacks")>();
  return { ...actual, usePackData: () => mocks.packData };
});

vi.mock("@/components/emoji/EmojiPackCard", () => ({
  EmojiPackCard: ({ pack, variant, kind }: { pack: EmojiPackData; variant: string; kind: string }) => (
    <div
      data-testid="pack-card"
      data-id={pack.id}
      data-variant={variant}
      data-kind={kind}
      data-emojis={(pack.emojis ?? []).map((e) => e.id).join(",")}
      data-count={pack.emoji_count}
    >
      {pack.name}
    </div>
  ),
}));

import EmojiPacks from "./EmojiPacks";

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

const PACK = (over: Partial<EmojiPackData> = {}): EmojiPackData => ({
  id: "pack-1",
  name: "Котики",
  slug: "cats",
  description: "милые котики",
  icon_url: null,
  author_id: "author-1",
  author_username: "alice",
  emoji_count: 2,
  subscriber_count: 5,
  is_public: true,
  created_at: "",
  updated_at: "",
  ...over,
});

function jsonResponse(data: unknown, success = true) {
  return Promise.resolve({
    json: async () => ({ success, data }),
  });
}

function renderPage(kind: "emoji" | "sticker" = "emoji", initialEntry = "/emojis") {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <EmojiPacks kind={kind} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.packData = { ownedPacks: [], subscribedPacks: [], isLoading: false };
  mockFetch.mockImplementation(() => jsonResponse([]));
});

describe("EmojiPacks page", () => {
  it("loads the emoji catalog and renders header navigation and catalog cards", async () => {
    mockFetch.mockImplementation(() => jsonResponse([PACK(), PACK({ id: "pack-2", name: "Собаки", slug: "dogs" })]));
    renderPage();

    await waitFor(() => expect(screen.getAllByTestId("pack-card")).toHaveLength(2));
    expect(mockFetch.mock.calls[0][0]).toBe("/api/v1/emoji_packs/catalog?limit=60");
    expect(screen.getByRole("heading", { name: "Эмодзи-паки" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Стикеры" }).getAttribute("href")).toBe("/stickers");
    expect(screen.getByRole("link", { name: /Создать/ }).getAttribute("href")).toBe("/emojis/create");
    expect(screen.getAllByTestId("pack-card")[0]).toHaveAttribute("data-variant", "catalog");
    expect(screen.getAllByTestId("pack-card")[0]).toHaveAttribute("data-kind", "emoji");

    fireEvent.click(screen.getByRole("button", { name: "Назад" }));
    expect(mocks.navigate).toHaveBeenCalledWith(-1);
  });

  it("uses sticker config and normalizes sticker API rows into shared packs", async () => {
    mockFetch.mockImplementation(() =>
      jsonResponse([
        {
          id: "sp-1",
          name: "Стикеры",
          slug: "stickers",
          description: null,
          icon_url: null,
          author_id: "a1",
          author_username: "bob",
          sticker_count: 2,
          subscriber_count: 3,
          is_public: true,
          is_subscribed: false,
          created_at: "",
          updated_at: "",
          stickers: [
            { id: "st-1", pack_id: "sp-1", name: "one", image_url: "one.webp", is_animated: false },
            { id: "st-2", pack_id: "sp-1", name: "two", image_url: "two.webp", is_animated: true },
          ],
        },
      ]),
    );
    renderPage("sticker", "/stickers");

    const card = await screen.findByTestId("pack-card");
    expect(mockFetch.mock.calls[0][0]).toBe("/api/v1/sticker_packs/catalog?limit=60");
    expect(screen.getByRole("heading", { name: "Стикер-паки" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Эмодзи" }).getAttribute("href")).toBe("/emojis");
    expect(screen.getByRole("link", { name: /Создать/ }).getAttribute("href")).toBe("/stickers/create");
    expect(card).toHaveAttribute("data-kind", "sticker");
    expect(card).toHaveAttribute("data-emojis", "st-1,st-2");
    expect(card).toHaveAttribute("data-count", "2");
  });

  it("shows catalog skeletons while loading and then the empty state", async () => {
    let resolve!: (value: unknown) => void;
    mockFetch.mockImplementation(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    const { container } = renderPage();
    await waitFor(() => expect(mockFetch).toHaveBeenCalled());
    expect(container.querySelectorAll(".animate-pulse")).toHaveLength(4);

    resolve({ json: async () => ({ success: true, data: [] }) });
    await waitFor(() => expect(screen.getByText("Пока нет публичных паков")).toBeInTheDocument());
    expect(screen.getByRole("link", { name: /Создать первый/ }).getAttribute("href")).toBe("/emojis/create");
  });

  it("debounces catalog search and aborts the previous request", async () => {
    mockFetch.mockImplementation(() => jsonResponse([]));
    renderPage();
    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByRole("textbox", { name: "Поиск паков" }), {
      target: { value: "кот" },
    });
    await waitFor(
      () =>
        expect(
          mockFetch.mock.calls.some(([url]) => String(url).includes("q=%D0%BA%D0%BE%D1%82")),
        ).toBe(true),
      { timeout: 1500 },
    );
    const firstSignal = mockFetch.mock.calls[0][1]?.signal as AbortSignal | undefined;
    expect(firstSignal?.aborted).toBe(true);

    mockFetch.mockClear();
    fireEvent.change(screen.getByRole("textbox", { name: "Поиск паков" }), {
      target: { value: "  " },
    });
    await waitFor(() => expect(mockFetch).toHaveBeenCalled(), { timeout: 1500 });
    expect(String(mockFetch.mock.calls[0][0])).toBe("/api/v1/emoji_packs/catalog?limit=60");
  });

  it("shows a search-empty state without the create CTA for no matches", async () => {
    renderPage();
    await waitFor(() => expect(mockFetch).toHaveBeenCalled());
    fireEvent.change(screen.getByRole("textbox", { name: "Поиск паков" }), {
      target: { value: "nope" },
    });
    await waitFor(() => expect(screen.getByText("Ничего не найдено")).toBeInTheDocument(), {
      timeout: 1500,
    });
    expect(screen.queryByText("Создать первый")).toBeNull();
  });

  it("ignores malformed catalog responses and logs real fetch failures", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockFetch.mockImplementationOnce(() => jsonResponse({ nope: true }, false));
    const { unmount } = renderPage();
    await waitFor(() => expect(screen.getByText("Пока нет публичных паков")).toBeInTheDocument());
    expect(errorSpy).not.toHaveBeenCalled();
    unmount();

    mockFetch.mockRejectedValueOnce(new Error("network down"));
    renderPage();
    await waitFor(() => expect(errorSpy).toHaveBeenCalled());
    expect(screen.getByText("Пока нет публичных паков")).toBeInTheDocument();
    errorSpy.mockRestore();
  });

  it("supports the mine tab with counts, local filtering and empty CTA", async () => {
    mocks.packData = {
      ownedPacks: [PACK(), PACK({ id: "p2", name: "Собаки", slug: "dogs", description: "гав", author_username: "bob" })],
      subscribedPacks: [],
      isLoading: false,
    };
    renderPage("sticker", "/stickers?tab=mine");

    expect(screen.getByRole("button", { name: /Мои паки/ })).toHaveTextContent("2");
    expect(screen.getAllByTestId("pack-card")).toHaveLength(2);
    expect(screen.getAllByTestId("pack-card")[0]).toHaveAttribute("data-variant", "owned");
    expect(mockFetch).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole("textbox", { name: "Поиск паков" }), {
      target: { value: "bob" },
    });
    expect(screen.getAllByTestId("pack-card")).toHaveLength(1);
    expect(screen.getByTestId("pack-card")).toHaveTextContent("Собаки");

    fireEvent.change(screen.getByRole("textbox", { name: "Поиск паков" }), {
      target: { value: "zzz" },
    });
    expect(screen.getByText("Ничего не найдено")).toBeInTheDocument();
  });

  it("shows the sticker-specific empty mine state and create link", () => {
    renderPage("sticker", "/stickers?tab=mine");
    expect(screen.getByText("Вы ещё не создали ни одного стикер-пака")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Создать пак/ }).getAttribute("href")).toBe(
      "/stickers/create",
    );
  });

  it("shows the installed tab, its empty state and switches back to the catalog", async () => {
    renderPage("emoji", "/emojis?tab=installed");
    expect(screen.getByText("Вы не установили ни одного пака")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Открыть каталог" }));
    await waitFor(() => expect(mockFetch).toHaveBeenCalled());
    expect(screen.queryByText("Вы не установили ни одного пака")).toBeNull();
  });

  it("renders subscribed packs in the installed tab and uses the store loading flag", () => {
    mocks.packData = {
      ownedPacks: [],
      subscribedPacks: [PACK({ name: "Установленный" })],
      isLoading: true,
    };
    const { rerender } = renderPage("emoji", "/emojis?tab=installed");
    expect(screen.getByTestId("pack-card")).toHaveAttribute("data-variant", "installed");

    mocks.packData = { ownedPacks: [], subscribedPacks: [], isLoading: true };
    rerender(
      <MemoryRouter initialEntries={["/emojis?tab=installed"]}>
        <EmojiPacks kind="emoji" />
      </MemoryRouter>,
    );
    expect(document.querySelectorAll(".animate-pulse")).toHaveLength(4);
  });

  it("switches tabs through the URL search params", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("Пока нет публичных паков")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /Мои паки/ }));
    expect(screen.getByText("Вы ещё не создали ни одного пака")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Установленные/ }));
    expect(screen.getByText("Вы не установили ни одного пака")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Каталог/ }));
    await waitFor(() => expect(screen.getByText("Пока нет публичных паков")).toBeInTheDocument());
  });

  it("shows the sticker catalog empty state wording", async () => {
    renderPage("sticker", "/stickers");
    await waitFor(() => expect(screen.getByText("Пока нет публичных стикер-паков")).toBeInTheDocument());
  });
});
