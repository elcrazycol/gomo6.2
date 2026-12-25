import { fireEvent, render, screen, waitFor, act } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

type ApiResult = { data?: unknown; error?: unknown };

const mocks = vi.hoisted(() => {
  const state = {
    toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() },
    getUser: vi.fn(),
    processEmojiImage: vi.fn(),
    uploadFile: vi.fn(),
    removeFile: vi.fn(),
    from: vi.fn(),
    slugChecks: [] as Array<{
      table: string;
      opts: unknown;
      slug?: unknown;
      neq: Array<[string, unknown]>;
    }>,
    insertCalls: [] as Array<{ table: string; payload: Record<string, unknown> }>,
    updateCalls: [] as Array<{
      table: string;
      payload: Record<string, unknown>;
      column: string;
      value: unknown;
    }>,
    slugResults: [] as ApiResult[],
    insertResult: { data: { id: "pack-new" }, error: null } as ApiResult,
    updateResult: { error: null } as ApiResult,
  };

  state.from.mockImplementation((table: string, opts?: unknown) => {
    const chain = {
      slug: undefined as unknown,
      neqCalls: [] as Array<[string, unknown]>,
      eq: vi.fn((column: string, value: unknown) => {
        if (column === "slug") chain.slug = value;
        return chain;
      }),
      neq: vi.fn((column: string, value: unknown) => {
        chain.neqCalls.push([column, value]);
        return chain;
      }),
      maybeSingle: vi.fn(async () => {
        state.slugChecks.push({ table, opts, slug: chain.slug, neq: chain.neqCalls });
        return state.slugResults.shift() ?? { data: null, error: null };
      }),
    };
    return {
      select: vi.fn(() => chain),
      update: vi.fn((payload: Record<string, unknown>) => ({
        eq: vi.fn(async (column: string, value: unknown) => {
          state.updateCalls.push({ table, payload, column, value });
          return state.updateResult;
        }),
      })),
      insert: vi.fn(async (payload: Record<string, unknown>) => {
        state.insertCalls.push({ table, payload });
        return state.insertResult;
      }),
    };
  });

  return state;
});

vi.mock("sonner", () => ({ toast: mocks.toast }));

vi.mock("@/integrations/api/compat", () => ({
  api: {
    auth: { getUser: () => mocks.getUser() },
    from: (table: string, opts?: unknown) => mocks.from(table, opts),
  },
}));

vi.mock("@/utils/storage", () => ({
  storageUrl: (_bucket: string, key?: string | null) => (key ? `/storage/${key}` : null),
  uploadFile: (...args: unknown[]) => mocks.uploadFile(...args),
  removeFile: (...args: unknown[]) => mocks.removeFile(...args),
}));

vi.mock("@/utils/emojiCompression", () => ({
  processEmojiImage: (...args: unknown[]) => mocks.processEmojiImage(...args),
}));

const createObjectURL = vi.fn();
const revokeObjectURL = vi.fn();

import { EmojiPackForm, slugify } from "./EmojiPackForm";

function makeFile(name = "icon.webp", type = "image/webp") {
  return new File(["bytes"], name, { type });
}

function renderForm(props: Partial<Parameters<typeof EmojiPackForm>[0]> = {}) {
  const onSuccess = vi.fn();
  const utils = render(
    <EmojiPackForm onSuccess={onSuccess} {...props} />,
  );
  return { ...utils, onSuccess };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
  createObjectURL.mockReturnValue("blob:pack-icon-1");
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    writable: true,
    value: createObjectURL,
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    writable: true,
    value: revokeObjectURL,
  });
  mocks.slugChecks = [];
  mocks.insertCalls = [];
  mocks.updateCalls = [];
  mocks.slugResults = [];
  mocks.insertResult = { data: { id: "pack-new" }, error: null };
  mocks.updateResult = { error: null };
  mocks.getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
  const processed = makeFile("icon.webp");
  mocks.processEmojiImage.mockResolvedValue({ file: processed, isAnimated: false });
  mocks.uploadFile.mockResolvedValue({ path: "u1/pack-new/_icon_1700000000000.webp" });
  mocks.removeFile.mockResolvedValue(undefined);
});

describe("slugify", () => {
  it("transliterates Cyrillic and builds a URL-safe slug", () => {
    expect(slugify("Привет, Мир!")).toBe("privet-mir");
    expect(slugify("  Ёжик в тумане  ")).toBe("ezhik-v-tumane");
  });

  it("lowercases, collapses separators and trims leading/trailing dashes", () => {
    expect(slugify("--Hello   World--")).toBe("hello-world");
    expect(slugify("!!!")).toBe("");
  });

  it("caps slugs at 96 chars without leaving a trailing dash", () => {
    const slug = slugify(`${"a".repeat(95)}-tail`);
    expect(slug.length).toBeLessThanOrEqual(96);
    expect(slug.endsWith("-")).toBe(false);
  });
});

describe("EmojiPackForm create mode", () => {
  it("mirrors name into slug until the slug is edited manually", () => {
    renderForm();
    const name = screen.getByLabelText("Название") as HTMLInputElement;
    const slug = screen.getByLabelText("Ссылка") as HTMLInputElement;

    fireEvent.change(name, { target: { value: "Котики Мира" } });
    expect(slug.value).toBe("kotiki-mira");

    fireEvent.change(slug, { target: { value: "  My--Custom__Slug!!" } });
    expect(slug.value).toBe("my-custom-slug-");

    fireEvent.change(name, { target: { value: "Другое имя" } });
    expect(slug.value).toBe("my-custom-slug-");
  });

  it("keeps submit disabled without a name and supports cancel", () => {
    const onCancel = vi.fn();
    renderForm({ onCancel });
    const submit = screen.getByRole("button", { name: "Создать пак" });
    expect(submit).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "   " } });
    expect(submit).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("creates a new pack and passes the created id to onSuccess", async () => {
    const { onSuccess } = renderForm();
    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "  Котики  " } });
    fireEvent.change(screen.getByLabelText("Описание"), { target: { value: "  милые  " } });
    fireEvent.click(screen.getByRole("switch", { name: "Публичный пак" }));
    expect(screen.getByRole("switch", { name: "Публичный пак" })).toHaveAttribute(
      "aria-checked",
      "false",
    );

    fireEvent.click(screen.getByRole("button", { name: "Создать пак" }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith("pack-new"));

    expect(mocks.slugChecks[0]).toMatchObject({
      table: "emoji_packs",
      opts: { ttlMs: 0 },
      slug: "kotiki",
      neq: [],
    });
    expect(mocks.insertCalls).toEqual([
      {
        table: "emoji_packs",
        payload: {
          name: "Котики",
          slug: "kotiki",
          description: "милые",
          icon_url: null,
          is_public: false,
        },
      },
    ]);
    expect(mocks.toast.success).toHaveBeenCalledWith("Пак создан");
  });

  it("uses a random fallback slug when the name has no transliterable chars", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.123456);
    const { onSuccess } = renderForm({ kind: "sticker" });
    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "!!!" } });
    fireEvent.click(screen.getByRole("button", { name: "Создать пак" }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
    expect(mocks.slugChecks[0].slug).toMatch(/^pack-[a-z0-9]{6}$/);
    expect(mocks.insertCalls[0].table).toBe("sticker_packs");
  });

  it("regenerates an auto-generated slug when it is already taken", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.123456789);
    mocks.slugResults = [
      { data: { id: "existing" }, error: null },
      { data: null, error: null },
    ];
    const { onSuccess } = renderForm();
    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Cats" } });
    fireEvent.click(screen.getByRole("button", { name: "Создать пак" }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalled());

    expect(mocks.slugChecks).toHaveLength(2);
    expect(mocks.slugChecks[0].slug).toBe("cats");
    expect(mocks.slugChecks[1].slug).toMatch(/^cats-[a-z0-9]+$/);
    expect(mocks.slugChecks[1].slug).not.toBe("cats");
    expect(mocks.insertCalls[0].payload.slug).toBe(mocks.slugChecks[1].slug);
  });

  it("refuses to save a manually chosen slug that is taken", async () => {
    mocks.slugResults = [{ data: { id: "existing" }, error: null }];
    const { onSuccess } = renderForm();
    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Cats" } });
    fireEvent.change(screen.getByLabelText("Ссылка"), { target: { value: "taken" } });
    fireEvent.click(screen.getByRole("button", { name: "Создать пак" }));

    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith(
        "Такая ссылка уже занята — выберите другую",
      ),
    );
    expect(mocks.insertCalls).toHaveLength(0);
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it("requires an authenticated user", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });
    renderForm();
    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Cats" } });
    fireEvent.click(screen.getByRole("button", { name: "Создать пак" }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith("Необходима авторизация"));
    expect(mocks.insertCalls).toHaveLength(0);
  });

  it("surfaces a generic error for database failures", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.insertResult = { data: null, error: new Error("database error: unique") };
    renderForm();
    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Cats" } });
    fireEvent.click(screen.getByRole("button", { name: "Создать пак" }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith("Ошибка сохранения"));
    errorSpy.mockRestore();
  });

  it("shows the real error message for non-database failures", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.insertResult = { data: null, error: new Error("slug duplicate") };
    renderForm();
    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Cats" } });
    fireEvent.click(screen.getByRole("button", { name: "Создать пак" }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith("slug duplicate"));
    errorSpy.mockRestore();
  });

  it("uploads the icon after creating the pack and updates the row", async () => {
    const { onSuccess } = renderForm();
    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Cats" } });
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    act(() => {
      fireEvent.change(fileInput, { target: { files: [makeFile("icon.webp")] } });
    });
    await waitFor(() => expect(screen.getByAltText("Иконка пака")).toHaveAttribute("src", "blob:pack-icon-1"));

    fireEvent.click(screen.getByRole("button", { name: "Создать пак" }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith("pack-new"));
    expect(mocks.processEmojiImage).toHaveBeenCalled();
    expect(mocks.uploadFile).toHaveBeenCalledWith(
      "emojis",
      "u1/pack-new/_icon_1700000000000.webp",
      expect.any(File),
      undefined,
      false,
    );
    expect(mocks.updateCalls).toEqual([
      {
        table: "emoji_packs",
        payload: { icon_url: "u1/pack-new/_icon_1700000000000.webp" },
        column: "id",
        value: "pack-new",
      },
    ]);
  });

  it("keeps the pack created when icon upload fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.uploadFile.mockRejectedValue(new Error("upload failed"));
    const { onSuccess } = renderForm();
    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Cats" } });
    fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [makeFile("icon.png")] },
    });
    await waitFor(() => expect(screen.getByAltText("Иконка пака")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Создать пак" }));
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith("Пак создан, но иконку не удалось загрузить"),
    );
    expect(onSuccess).toHaveBeenCalledWith("pack-new");
    errorSpy.mockRestore();
  });
});

describe("EmojiPackForm icon handling", () => {
  it("uses the first item as auto icon until a custom one is picked and removed", async () => {
    renderForm({ kind: "sticker", autoIconUrl: "/auto/icon.webp" });
    expect(screen.getByAltText("Иконка пака")).toHaveAttribute("src", "/auto/icon.webp");
    expect(
      screen.getByText(/Сейчас используется первый эмодзи пака/),
    ).toBeInTheDocument();

    act(() => {
      fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, {
        target: { files: [makeFile("custom.gif", "image/gif")] },
      });
    });
    await waitFor(() =>
      expect(screen.getByAltText("Иконка пака")).toHaveAttribute("src", "blob:pack-icon-1"),
    );

    fireEvent.click(screen.getByRole("button", { name: /убрать/ }));
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:pack-icon-1");
    expect(screen.getByAltText("Иконка пака")).toHaveAttribute("src", "/auto/icon.webp");
  });

  it("shows a toast when image processing fails and resets the input", async () => {
    mocks.processEmojiImage.mockRejectedValue(new Error("слишком большой"));
    renderForm();
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [makeFile("huge.png")] } });
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith("слишком большой"));
    expect(input.value).toBe("");
  });

  it("uses a generic processing error for non-Error rejections", async () => {
    mocks.processEmojiImage.mockRejectedValue("nope");
    renderForm();
    fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [makeFile("bad.png")] },
    });
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith("Не удалось обработать изображение"),
    );
  });
});

describe("EmojiPackForm edit mode", () => {
  const initial = {
    id: "pack-1",
    name: "Старое имя",
    slug: "old-slug",
    description: "старое описание",
    icon_url: "u1/pack-1/old.webp",
    is_public: false,
  };

  it("prefills fields, keeps the slug manual and checks uniqueness excluding self", async () => {
    const { onSuccess } = renderForm({ initialData: initial });
    expect(screen.getByLabelText("Название")).toHaveValue("Старое имя");
    expect(screen.getByLabelText("Ссылка")).toHaveValue("old-slug");
    expect(screen.getByLabelText("Описание")).toHaveValue("старое описание");
    expect(screen.getByAltText("Иконка пака")).toHaveAttribute(
      "src",
      "/storage/u1/pack-1/old.webp",
    );

    fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Новое имя" } });
    expect(screen.getByLabelText("Ссылка")).toHaveValue("old-slug");

    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith("pack-1"));
    expect(mocks.slugChecks[0]).toMatchObject({
      table: "emoji_packs",
      slug: "old-slug",
      neq: [["id", "pack-1"]],
    });
    expect(mocks.updateCalls).toEqual([
      {
        table: "emoji_packs",
        payload: {
          name: "Новое имя",
          slug: "old-slug",
          description: "старое описание",
          icon_url: "u1/pack-1/old.webp",
          is_public: false,
        },
        column: "id",
        value: "pack-1",
      },
    ]);
    expect(mocks.toast.success).toHaveBeenCalledWith("Пак обновлён");
  });

  it("clears the icon when it was removed", async () => {
    renderForm({ initialData: initial, kind: "sticker" });
    expect(screen.getByAltText("Иконка пака")).toHaveAttribute(
      "src",
      "/storage/u1/pack-1/old.webp",
    );
    fireEvent.click(screen.getByRole("button", { name: /убрать/ }));
    expect(screen.queryByAltText("Иконка пака")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(mocks.updateCalls).toHaveLength(1));
    expect(mocks.updateCalls[0].payload.icon_url).toBeNull();
    await waitFor(() =>
      expect(mocks.removeFile).toHaveBeenCalledWith("emojis", "u1/pack-1/old.webp"),
    );
  });

  it("replaces the icon, uploads a unique key and deletes the old file", async () => {
    mocks.uploadFile.mockResolvedValue({ path: "u1/pack-1/_icon_1700000000000.webp" });
    renderForm({ initialData: initial });
    act(() => {
      fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, {
        target: { files: [makeFile("new.png", "image/png")] },
      });
    });
    await waitFor(() =>
      expect(screen.getByAltText("Иконка пака")).toHaveAttribute("src", "blob:pack-icon-1"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith("Пак обновлён"));

    expect(mocks.updateCalls[0].payload.icon_url).toBe(
      "u1/pack-1/_icon_1700000000000.webp",
    );
    expect(mocks.removeFile).toHaveBeenCalledWith("emojis", "u1/pack-1/old.webp");
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:pack-icon-1");
  });

  it("adds an icon to an edit pack that had none", async () => {
    renderForm({
      initialData: { ...initial, icon_url: null },
      autoIconUrl: "/auto.webp",
    });
    expect(screen.getByAltText("Иконка пака")).toHaveAttribute("src", "/auto.webp");
    act(() => {
      fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, {
        target: { files: [makeFile("new.png", "image/png")] },
      });
    });
    await waitFor(() =>
      expect(screen.getByAltText("Иконка пака")).toHaveAttribute("src", "blob:pack-icon-1"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(mocks.updateCalls).toHaveLength(1));
    expect(mocks.updateCalls[0].payload.icon_url).toBe("u1/pack-new/_icon_1700000000000.webp");
    expect(mocks.removeFile).not.toHaveBeenCalled();
  });

  it("reports update errors and keeps the form available", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.updateResult = { error: new Error("update failed") };
    renderForm({ initialData: initial });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith("update failed"));
    expect(screen.getByRole("button", { name: "Сохранить" })).not.toBeDisabled();
    // The old icon stays intact when the DB update fails.
    expect(mocks.removeFile).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("rejects a taken slug when editing and calls neq with the current id", async () => {
    mocks.slugResults = [{ data: { id: "other" }, error: null }];
    renderForm({ initialData: initial });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith("Такая ссылка уже занята — выберите другую"),
    );
    expect(mocks.slugChecks[0].neq).toEqual([["id", "pack-1"]]);
    expect(mocks.updateCalls).toHaveLength(0);
  });

  it("syncs fields when the parent supplies refreshed initial data", () => {
    const { rerender } = renderForm({ initialData: initial });
    rerender(
      <EmojiPackForm
        initialData={{ ...initial, name: "Обновлённое", slug: "new-slug", description: null, icon_url: null }}
        onSuccess={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Название")).toHaveValue("Обновлённое");
    expect(screen.getByLabelText("Ссылка")).toHaveValue("new-slug");
    expect(screen.getByLabelText("Описание")).toHaveValue("");
  });
});
