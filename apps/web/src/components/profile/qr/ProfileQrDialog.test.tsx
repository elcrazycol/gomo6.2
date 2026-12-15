import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ProfileQrDialog } from "./ProfileQrDialog";

const toDataURL = vi.fn(async (_text: string, _options?: unknown) => "data:image/png;base64,AAA");
vi.mock("qrcode", () => ({ default: { toDataURL: (text: string, options?: unknown) => toDataURL(text, options) } }));

// The page resolves the owner's wallpaper emoji through the shared catalogue.
const resolveEmojis = vi.fn(async () => {});
vi.mock("@/contexts/EmojiDataContext", () => ({
  useEmojiData: () => ({
    allEmojis: new Map([
      ["e1", { id: "e1", pack_id: "p1", name: "cat", image_url: "u1/cat.webp", is_animated: false, unicode_triggers: [] }],
    ]),
    // The picker is lazy: give it the whole context shape it reads.
    subscribedPacks: [],
    ownedPacks: [],
    isLoading: false,
    resolveEmojis,
  }),
}));

const profile = { id: "u1", public_id: 42, username: "demo", display_name: "Демо Аккаунт" };
const design = { color: "#ffffff", emojiId: null };

function renderDialog(overrides: Partial<React.ComponentProps<typeof ProfileQrDialog>> = {}) {
  const onDesignChange = overrides.onDesignChange ?? vi.fn();
  const onClose = overrides.onClose ?? vi.fn();
  const props: React.ComponentProps<typeof ProfileQrDialog> = {
    open: true,
    onClose,
    profile,
    design,
    canEdit: true,
    onDesignChange,
    ...overrides,
  };
  return { ...render(<ProfileQrDialog {...props} />), onDesignChange, onClose };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("ProfileQrDialog", () => {
  it("renders the generated code, the logo and the @username", async () => {
    renderDialog();

    expect(screen.getByTestId("profile-qr-card")).toHaveTextContent("@demo");
    const code = await screen.findByRole("img", { name: "@demo" });
    await waitFor(() => expect(code).toHaveAttribute("src", "data:image/png;base64,AAA"));

    // The code encodes the public-number profile URL.
    expect(toDataURL).toHaveBeenCalledWith(
      expect.stringContaining("/profile/42"),
      expect.objectContaining({ errorCorrectionLevel: "H", margin: 2 }),
    );
    // Brand mark sits in the middle of the card.
    expect(document.querySelector("svg[data-gomo6-mark]")).not.toBeNull();
  });

  it("shows the owner's saved design to every visitor", async () => {
    renderDialog({ design: { color: "#dbeafe", emojiId: "e1" }, canEdit: false });

    expect(screen.getByTestId("profile-qr-card")).toHaveStyle({ backgroundColor: "#dbeafe" });
    await waitFor(() =>
      expect(toDataURL).toHaveBeenLastCalledWith(
        expect.any(String),
        expect.objectContaining({ color: expect.objectContaining({ light: "#dbeafe" }) }),
      ),
    );

    // The owner's wallpaper emoji is rendered on the background…
    const wallpaper = await waitFor(() => {
      const imgs = Array.from(document.querySelectorAll<HTMLImageElement>("img"));
      const found = imgs.filter((img) => img.src.includes("/emojis/u1/cat.webp"));
      expect(found.length).toBeGreaterThan(0);
      return found;
    });
    expect(wallpaper[0]).toBeInTheDocument();

    // …and the skin controls are the owner's alone.
    expect(screen.queryByRole("button", { name: "Цвет" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Эмодзи" })).toBeNull();
  });

  it("lets the owner recolour the card and reports the choice upward", async () => {
    const { onDesignChange } = renderDialog();
    await screen.findByRole("img", { name: "@demo" });

    fireEvent.click(screen.getByRole("button", { name: "Цвет" }));
    fireEvent.click(screen.getByRole("button", { name: "#dbeafe" }));

    expect(onDesignChange).toHaveBeenCalledWith({ color: "#dbeafe", emojiId: null });
  });

  it("copies the profile link when the system share sheet is unavailable", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    Object.defineProperty(navigator, "share", { value: undefined, configurable: true });

    renderDialog();
    fireEvent.click(screen.getByTestId("profile-qr-share"));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining("/profile/42")));
  });

  it("falls back to a pre-selected link when the clipboard is blocked", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn(async () => { throw new Error("denied"); }) },
      configurable: true,
    });
    Object.defineProperty(navigator, "share", { value: undefined, configurable: true });

    renderDialog();
    fireEvent.click(screen.getByTestId("profile-qr-share"));

    // No error toast path — the user gets the link itself, ready to copy.
    const input = await screen.findByTestId("profile-qr-link-input");
    expect((input as HTMLInputElement).value).toContain("/profile/42");
    await waitFor(() => expect(document.activeElement).toBe(input));
  });

  it("closes on Escape and on the close button", async () => {
    const { onClose } = renderDialog();
    // Flush the QR generation promise before asserting keyboard behaviour.
    await screen.findByRole("img", { name: "@demo" });

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Закрыть" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("renders nothing while closed and renders no portal", () => {
    renderDialog({ open: false });
    expect(screen.queryByTestId("profile-qr-card")).toBeNull();
    expect(document.body.style.overflow).not.toBe("hidden");
  });
});
