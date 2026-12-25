import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EmojiPackData } from "@/contexts/EmojiDataContext";

const mocks = vi.hoisted(() => ({
  state: {
    subscribedPackIds: new Set<string>(),
    ownedPacks: [] as EmojiPackData[],
    subscribeToPack: vi.fn(),
    unsubscribeFromPack: vi.fn(),
  },
}));

vi.mock("@/lib/assetPacks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/assetPacks")>();
  return {
    ...actual,
    usePackData: () => mocks.state,
  };
});

import { EmojiPackCard, PackThumb } from "./EmojiPackCard";

const PACK: EmojiPackData = {
  id: "pack-1",
  name: "Котики",
  slug: "cats",
  description: null,
  icon_url: "u/p/icon.webp",
  author_id: "author-1",
  author_username: "alice",
  emoji_count: 3,
  subscriber_count: 7,
  is_public: true,
  created_at: "",
  updated_at: "",
  emojis: [
    {
      id: "e1",
      pack_id: "pack-1",
      name: "Кот",
      image_url: "u/p/cat.webp",
      is_animated: false,
      unicode_triggers: [],
    },
  ],
};

function renderCard(pack: EmojiPackData = PACK, props: Partial<Parameters<typeof EmojiPackCard>[0]> = {}) {
  return render(
    <MemoryRouter>
      <EmojiPackCard pack={pack} {...props} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mocks.state.subscribedPackIds = new Set();
  mocks.state.ownedPacks = [];
  mocks.state.subscribeToPack.mockReset().mockResolvedValue(true);
  mocks.state.unsubscribeFromPack.mockReset().mockResolvedValue(true);
});

describe("PackThumb", () => {
  it("uses the pack icon when set", () => {
    const { container } = render(<PackThumb pack={PACK} />);
    expect(container.querySelector("img")?.getAttribute("src")).toContain(
      "/storage/v1/object/emojis/u/p/icon.webp",
    );
  });

  it("falls back to the first emoji when the pack has no icon", () => {
    const { container } = render(<PackThumb pack={{ ...PACK, icon_url: null }} />);
    const img = container.querySelector("img");
    expect(img?.getAttribute("src")).toContain("/storage/v1/object/emojis/u/p/cat.webp");
  });

  it("renders a placeholder when neither icon nor emoji exists", () => {
    const { container } = render(<PackThumb pack={{ ...PACK, icon_url: null, emojis: [] }} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
  });
});

describe("EmojiPackCard", () => {
  it("renders pack metadata and links to the public pack page", () => {
    renderCard();

    expect(screen.getByText("Котики")).toBeInTheDocument();
    expect(screen.getByText("3 эмодзи · @alice")).toBeInTheDocument();
    expect(screen.getByText("7")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Котики/ }).getAttribute("href")).toBe("/emojis/pack/cats");
    expect(screen.getByRole("button", { name: "Установить" })).toBeInTheDocument();
  });

  it("uses sticker wording and routes for sticker packs", () => {
    renderCard({ ...PACK, is_public: false, author_username: undefined }, { kind: "sticker" });

    expect(screen.getByText("3 стикеров")).toBeInTheDocument();
    expect(screen.getByText("приватный")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Котики/ }).getAttribute("href")).toBe(
      "/stickers/pack/cats",
    );
  });

  it("subscribes with the pack snapshot and locks the button while busy", async () => {
    let resolve!: (value: boolean) => void;
    mocks.state.subscribeToPack.mockReturnValue(
      new Promise<boolean>((r) => {
        resolve = r;
      }),
    );
    renderCard();

    const button = screen.getByRole("button", { name: "Установить" });
    fireEvent.click(button);
    await waitFor(() => expect(mocks.state.subscribeToPack).toHaveBeenCalledWith(PACK.id, PACK));
    expect(button).toBeDisabled();
    expect(button.querySelector(".animate-spin")).not.toBeNull();

    // A second click while busy must not double-subscribe.
    fireEvent.click(button);
    expect(mocks.state.subscribeToPack).toHaveBeenCalledTimes(1);

    resolve(true);
    await waitFor(() => expect(button).not.toBeDisabled());
  });

  it("unsubscribes from an installed pack in the catalog and installed variants", async () => {
    mocks.state.subscribedPackIds = new Set([PACK.id]);
    const { rerender } = renderCard();

    const installedToggle = screen.getByRole("button", { name: "Установлен" });
    fireEvent.click(installedToggle);
    await waitFor(() => expect(mocks.state.unsubscribeFromPack).toHaveBeenCalledWith(PACK.id));

    mocks.state.unsubscribeFromPack.mockClear();
    rerender(
      <MemoryRouter>
        <EmojiPackCard pack={PACK} variant="installed" />
      </MemoryRouter>,
    );
    const removeButton = screen.getByRole("button", { name: "Убрать" });
    fireEvent.click(removeButton);
    await waitFor(() => expect(mocks.state.unsubscribeFromPack).toHaveBeenCalledWith(PACK.id));
  });

  it("shows the edit action for an owned pack in the catalog", () => {
    mocks.state.ownedPacks = [PACK];
    renderCard();

    const link = screen.getByRole("link", { name: /Мой пак/ });
    expect(link.getAttribute("href")).toBe("/emojis/edit/pack-1");
    expect(screen.queryByRole("button", { name: "Установить" })).toBeNull();
  });

  it("renders the owned variant with edit link and no install action", () => {
    renderCard(PACK, { variant: "owned", kind: "sticker" });

    const links = screen.getAllByRole("link");
    expect(links[0].getAttribute("href")).toBe("/stickers/edit/pack-1");
    expect(screen.getByText("Редактировать")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
