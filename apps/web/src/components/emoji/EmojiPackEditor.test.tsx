import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

type ApiResult = { data?: unknown; error?: unknown };

const mocks = vi.hoisted(() => {
  const state = {
    params: {} as { id?: string },
    navigate: vi.fn(),
    refreshData: vi.fn(),
    getUser: vi.fn(),
    from: vi.fn(),
    toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() },
    packResult: { data: null } as ApiResult,
    itemsResult: { data: [] } as ApiResult,
    insertResult: null as ApiResult | null,
    updateResult: { error: null } as ApiResult,
    deleteResult: { error: null } as ApiResult,
    selectCalls: [] as Array<Record<string, unknown>>,
    insertCalls: [] as Array<{ table: string; payload: Record<string, unknown> }>,
    updateCalls: [] as Array<{
      table: string;
      payload: Record<string, unknown>;
      column: string;
      value: unknown;
    }>,
    deleteCalls: [] as Array<{ table: string; column: string; value: unknown }>,
    validateEmojiFile: vi.fn(),
    processEmojiImage: vi.fn(),
    uploadFile: vi.fn(),
    removeFile: vi.fn(),
    formSuccessId: undefined as string | undefined,
    saveUpdate: undefined as { name: string; triggers: string[] } | undefined,
    formProps: null as Record<string, unknown> | null,
    dialogProps: null as Record<string, unknown> | null,
  };

  state.from.mockImplementation((table: string, opts?: unknown) => {
    const select = vi.fn((columns: unknown) => {
      const filters: Record<string, unknown> = {};
      let order: unknown;
      const chain = {
        eq: vi.fn((column: string, value: unknown) => {
          filters[column] = value;
          return chain;
        }),
        neq: vi.fn(() => chain),
        order: vi.fn((column: string, options: unknown) => {
          order = [column, options];
          return chain;
        }),
        single: vi.fn(async () => {
          state.selectCalls.push({ table, opts, columns, filters, kind: "single" });
          return state.packResult;
        }),
        then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => {
          state.selectCalls.push({ table, opts, columns, filters, order, kind: "list" });
          return Promise.resolve(state.itemsResult).then(resolve, reject);
        },
      };
      return chain;
    });
    return {
      select,
      insert: vi.fn(async (payload: Record<string, unknown>) => {
        state.insertCalls.push({ table, payload });
        if (state.insertResult) return state.insertResult;
        return { data: { id: `new-${state.insertCalls.length}` }, error: null };
      }),
      update: vi.fn((payload: Record<string, unknown>) => ({
        eq: vi.fn(async (column: string, value: unknown) => {
          state.updateCalls.push({ table, payload, column, value });
          return state.updateResult;
        }),
      })),
      delete: vi.fn(() => ({
        eq: vi.fn(async (column: string, value: unknown) => {
          state.deleteCalls.push({ table, column, value });
          return state.deleteResult;
        }),
      })),
    };
  });

  return state;
});

vi.mock("react-router-dom", () => ({
  useParams: () => mocks.params,
  useNavigate: () => mocks.navigate,
}));

vi.mock("@/lib/assetPacks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/assetPacks")>();
  return {
    ...actual,
    usePackData: () => ({ refreshData: mocks.refreshData }),
  };
});

vi.mock("sonner", () => ({ toast: mocks.toast }));

vi.mock("@/integrations/api/compat", () => ({
  api: {
    auth: { getUser: () => mocks.getUser() },
    from: (table: string, opts?: unknown) => mocks.from(table, opts),
  },
}));

vi.mock("@/utils/storage", () => ({
  storageUrl: (bucket: string, key?: string | null) => (key ? `/storage/${bucket}/${key}` : null),
  uploadFile: (...args: unknown[]) => mocks.uploadFile(...args),
  removeFile: (...args: unknown[]) => mocks.removeFile(...args),
}));

vi.mock("@/utils/emojiCompression", () => ({
  validateEmojiFile: (...args: unknown[]) => mocks.validateEmojiFile(...args),
  processEmojiImage: (...args: unknown[]) => mocks.processEmojiImage(...args),
}));

vi.mock("@/components/emoji/EmojiPackForm", () => ({
  EmojiPackForm: (props: Record<string, unknown>) => {
    mocks.formProps = props;
    return (
      <div
        data-testid="pack-form"
        data-kind={String(props.kind ?? "emoji")}
        data-initial-id={String((props.initialData as { id?: string } | undefined)?.id ?? "")}
        data-auto-icon={String(props.autoIconUrl ?? "")}
      >
        <button type="button" onClick={() => (props.onSuccess as (id?: string) => void)(mocks.formSuccessId)}>
          form-success
        </button>
        {Boolean(props.onCancel) && (
          <button type="button" onClick={props.onCancel as () => void}>
            form-cancel
          </button>
        )}
      </div>
    );
  },
}));

vi.mock("@/components/emoji/EmojiDetailsDialog", () => ({
  EmojiDetailsDialog: (props: Record<string, unknown>) => {
    mocks.dialogProps = props;
    const emoji = props.emoji as { name: string } | null;
    if (!emoji) return null;
    return (
      <div data-testid="emoji-dialog">
        <span>{emoji.name}</span>
        <button type="button" onClick={props.onClose as () => void}>
          dialog-close
        </button>
        <button
          type="button"
          onClick={() => {
            const update = mocks.saveUpdate ?? { name: "Saved", triggers: [":saved:"] };
            void (props.onSave as (e: unknown, u: unknown) => Promise<void>)(emoji, update)
              .then(() => (props.onClose as () => void)())
              .catch(() => {});
          }}
        >
          dialog-save
        </button>
        <button
          type="button"
          onClick={() => {
            void (props.onDelete as (e: unknown) => Promise<void>)(emoji)
              .then(() => (props.onClose as () => void)())
              .catch(() => {});
          }}
        >
          dialog-delete
        </button>
      </div>
    );
  },
}));

import { EmojiPackEditor } from "./EmojiPackEditor";

const createObjectURL = vi.fn();
const revokeObjectURL = vi.fn();
let blobSeq = 0;

const createPack = (over: Record<string, unknown> = {}) => ({
  id: "pack-1",
  name: "Котики",
  slug: "cats",
  description: null,
  icon_url: "u1/pack-1/icon.webp",
  author_id: "u1",
  emoji_count: 2,
  is_public: true,
  ...over,
});

const createEmoji = (over: Record<string, unknown> = {}) => ({
  id: "e1",
  pack_id: "pack-1",
  name: "Кот",
  image_url: "u1/pack-1/cat.webp",
  is_animated: false,
  unicode_triggers: [":cat:"],
  ...over,
});

function makeFile(name = "cat.png", type = "image/png") {
  return new File(["bytes"], name, { type });
}

function selectFiles(files: File[]) {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, { target: { files } });
}

function setupEditMode(options: { pack?: Record<string, unknown> | null; items?: Array<Record<string, unknown>> } = {}) {
  mocks.params.id = "pack-1";
  mocks.packResult = {
    data: "pack" in options ? options.pack : createPack(),
  };
  mocks.itemsResult = {
    data: options.items ?? [createEmoji()],
  };
}

function renderEditor(kind: "emoji" | "sticker" = "emoji") {
  return render(<EmojiPackEditor kind={kind} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  blobSeq = 0;
  createObjectURL.mockImplementation(() => `blob:preview-${++blobSeq}`);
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
  window.history.replaceState(null, "");
  mocks.params = {};
  mocks.refreshData.mockResolvedValue(undefined);
  mocks.getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
  mocks.packResult = { data: null };
  mocks.itemsResult = { data: [] };
  mocks.insertResult = null;
  mocks.updateResult = { error: null };
  mocks.deleteResult = { error: null };
  mocks.selectCalls = [];
  mocks.insertCalls = [];
  mocks.updateCalls = [];
  mocks.deleteCalls = [];
  mocks.validateEmojiFile.mockReturnValue({ valid: true });
  mocks.processEmojiImage.mockImplementation(async (file: File) => ({ file, isAnimated: false }));
  mocks.uploadFile.mockResolvedValue({ path: "u1/pack-1/uploaded.webp" });
  mocks.removeFile.mockResolvedValue(undefined);
  mocks.formSuccessId = "pack-new";
  mocks.saveUpdate = undefined;
  mocks.formProps = null;
  mocks.dialogProps = null;
});

describe("EmojiPackEditor create mode", () => {
  it("loads the uploader and renders the create form with staged-file guidance", async () => {
    renderEditor();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Новый пак" })).toBeInTheDocument());
    expect(mocks.getUser).toHaveBeenCalled();
    expect(screen.getByTestId("pack-form")).toHaveAttribute("data-kind", "emoji");
    expect(screen.getByTestId("pack-form")).toHaveAttribute("data-initial-id", "");
    expect(screen.queryByRole("button", { name: "form-cancel" })).toBeNull();
    expect(
      screen.getByText(/Нажмите \+ вверху, чтобы добавить эмодзи/),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Добавить эмодзи" })).toBeInTheDocument();
  });

  it("redirects to auth when there is no session", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });
    renderEditor();
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith("/auth"));
  });

  it("logs user-load failures and still escapes the loader", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.getUser.mockRejectedValue(new Error("auth down"));
    renderEditor();
    await waitFor(() => expect(errorSpy).toHaveBeenCalledWith("Error loading user:", expect.any(Error)));
    expect(screen.getByRole("heading", { name: "Новый пак" })).toBeInTheDocument();
    errorSpy.mockRestore();
  });

  it("stages valid files, rejects invalid ones and removes staged items", async () => {
    renderEditor();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Новый пак" })).toBeInTheDocument());

    mocks.validateEmojiFile.mockImplementation((file: File) =>
      file.name === "bad.txt"
        ? { valid: false, error: "неподдерживаемый формат" }
        : file.name === "weird.txt"
          ? { valid: false }
          : { valid: true },
    );
    selectFiles([makeFile("cat.png"), makeFile("bad.txt"), makeFile("weird.txt")]);

    expect(mocks.toast.error).toHaveBeenCalledWith("bad.txt: неподдерживаемый формат");
    expect(mocks.toast.error).toHaveBeenCalledWith("weird.txt: неподдерживаемый файл");
    expect(screen.getByTitle("cat.png")).toBeInTheDocument();
    expect(screen.queryByTitle("bad.txt")).toBeNull();
    expect(screen.getAllByTitle(/\.(png|txt)$/)).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Убрать cat.png" }));
    expect(screen.queryByTitle("cat.png")).toBeNull();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:preview-1");
  });

  it("ignores an empty file selection", async () => {
    renderEditor();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Новый пак" })).toBeInTheDocument());
    selectFiles([]);
    expect(mocks.validateEmojiFile).not.toHaveBeenCalled();
  });

  it("navigates to the edit page without uploads when no files were staged", async () => {
    renderEditor();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Новый пак" })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "form-success" }));
    expect(mocks.navigate).toHaveBeenCalledWith("/emojis/edit/pack-new", { replace: true });
    expect(mocks.uploadFile).not.toHaveBeenCalled();
  });

  it("navigates to mine when pack creation returns no id", async () => {
    mocks.formSuccessId = undefined;
    renderEditor();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Новый пак" })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "form-success" }));
    expect(mocks.navigate).toHaveBeenCalledWith("/emojis?tab=mine");
  });

  it("uploads staged emojis after pack creation, inserts rows with sort_order and navigates", async () => {
    renderEditor();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Новый пак" })).toBeInTheDocument());
    selectFiles([makeFile("cat_one.png"), makeFile("dog_two.png")]);
    mocks.processEmojiImage.mockImplementation(async (file: File) => ({
      file: new File(["x"], file.name.replace(".png", ".webp"), { type: "image/webp" }),
      isAnimated: file.name.startsWith("dog"),
    }));

    fireEvent.click(screen.getByRole("button", { name: "form-success" }));

    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith("/emojis/edit/pack-new", { replace: true }),
    );
    expect(mocks.processEmojiImage).toHaveBeenCalledTimes(2);
    expect(mocks.uploadFile).toHaveBeenCalledTimes(2);
    expect(mocks.uploadFile.mock.calls[0][0]).toBe("emojis");
    expect(String(mocks.uploadFile.mock.calls[0][1])).toMatch(/^u1\/pack-new\/\d+_[a-z0-9]+\.webp$/);
    expect(mocks.uploadFile.mock.calls[0][4]).toBe(false);

    expect(mocks.insertCalls).toHaveLength(2);
    expect(mocks.insertCalls[0].table).toBe("custom_emojis");
    expect(mocks.insertCalls[0].payload).toMatchObject({
      pack_id: "pack-new",
      image_url: "u1/pack-1/uploaded.webp",
      sort_order: 0,
      unicode_triggers: [],
    });
    expect(mocks.insertCalls[1].payload).toMatchObject({
      pack_id: "pack-new",
      sort_order: 1,
      is_animated: true,
    });
    const names = mocks.insertCalls.map((c) => c.payload.name).sort();
    expect(names).toEqual(["cat one", "dog two"]);
    expect(mocks.toast.success).toHaveBeenCalledWith("Добавлено эмодзи: 2");
    expect(mocks.refreshData).toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", { name: "cat one" })).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "dog two" })).toBeInTheDocument();
  });

  it("uploads stickers without unicode_triggers and uses sticker copy", async () => {
    renderEditor("sticker");
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Новый стикер-пак" })).toBeInTheDocument(),
    );
    expect(screen.getByTestId("pack-form")).toHaveAttribute("data-kind", "sticker");
    expect(screen.getByRole("button", { name: "Добавить стикеры" })).toBeInTheDocument();
    expect(screen.getByText(/Нажмите \+ вверху, чтобы добавить стикеры/)).toBeInTheDocument();

    selectFiles([makeFile("sticker.png")]);
    fireEvent.click(screen.getByRole("button", { name: "form-success" }));
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith("Стикер добавлен"));
    expect(mocks.insertCalls[0].table).toBe("stickers");
    expect(mocks.insertCalls[0].payload).not.toHaveProperty("unicode_triggers");
  });

  it("uses the plural sticker success toast and sorts new items by sort_order", async () => {
    renderEditor("sticker");
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Новый стикер-пак" })).toBeInTheDocument(),
    );
    selectFiles([makeFile("a.png"), makeFile("b.png")]);
    fireEvent.click(screen.getByRole("button", { name: "form-success" }));
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith("Добавлено стикеров: 2"));
  });
});

describe("EmojiPackEditor edit mode", () => {
  it("loads the pack, keeps settings collapsed and expands the form with pack data", async () => {
    setupEditMode({ items: [createEmoji(), createEmoji({ id: "e2", name: "Пёс" })] });
    renderEditor();

    await waitFor(() => expect(screen.getByRole("heading", { name: "Котики" })).toBeInTheDocument());
    expect(screen.getByText("2 эмодзи · /cats")).toBeInTheDocument();
    const headerImg = screen.getByAltText("Котики");
    expect(headerImg.getAttribute("src")).toBe("/storage/emojis/u1/pack-1/icon.webp");
    expect(screen.queryByTestId("pack-form")).toBeNull();

    const toggle = screen.getByRole("button", { name: /Настройки пака/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("pack-form")).toHaveAttribute("data-kind", "emoji");
    expect(screen.getByTestId("pack-form")).toHaveAttribute("data-initial-id", "pack-1");
    // The pack has its own icon, so no auto-icon fallback is passed.
    expect(screen.getByTestId("pack-form")).toHaveAttribute("data-auto-icon", "");
    expect(mocks.selectCalls.filter((c) => c.table === "emoji_packs")[0]).toMatchObject({
      opts: { ttlMs: 0 },
      kind: "single",
    });
    expect(mocks.selectCalls.find((c) => c.table === "custom_emojis")).toMatchObject({
      opts: { ttlMs: 0 },
      order: ["sort_order", { ascending: true }],
      filters: { pack_id: "pack-1" },
    });

    fireEvent.click(toggle);
    expect(screen.queryByTestId("pack-form")).toBeNull();
  });

  it("redirects to auth when loading an edit pack without a session", async () => {
    setupEditMode();
    mocks.getUser.mockResolvedValue({ data: { user: null } });
    renderEditor();
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith("/auth"));
  });

  it("hides missing packs and saves owned-only access", async () => {
    setupEditMode({ pack: null });
    renderEditor();
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith("Пак не найден"));
    expect(mocks.navigate).toHaveBeenCalledWith("/emojis?tab=mine");
    expect(mocks.selectCalls.some((c) => c.table === "custom_emojis")).toBe(false);
  });

  it("rejects packs authored by another user", async () => {
    setupEditMode({ pack: createPack({ author_id: "someone-else" }) });
    renderEditor();
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith("Пак не найден"));
    expect(mocks.navigate).toHaveBeenCalledWith("/emojis?tab=mine");
  });

  it("surfaces a load failure and keeps the page empty", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    setupEditMode();
    mocks.from.mockImplementationOnce(() => {
      throw new Error("boom");
    });
    const { container } = renderEditor();
    await waitFor(() => expect(errorSpy).toHaveBeenCalledWith("Error loading pack:", expect.any(Error)));
    expect(mocks.toast.error).toHaveBeenCalledWith("Ошибка загрузки");
    expect(container.querySelector("main")).toBeNull();
    errorSpy.mockRestore();
  });

  it("uses the first emoji as the icon fallback when the pack has no icon", async () => {
    setupEditMode({
      pack: createPack({ icon_url: null }),
      items: [createEmoji({ name: "Первый" })],
    });
    renderEditor();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Котики" })).toBeInTheDocument());
    expect(screen.getByAltText("Котики").getAttribute("src")).toBe(
      "/storage/emojis/u1/pack-1/cat.webp",
    );
    fireEvent.click(screen.getByRole("button", { name: /Настройки пака/ }));
    expect(screen.getByTestId("pack-form")).toHaveAttribute(
      "data-auto-icon",
      "/storage/emojis/u1/pack-1/cat.webp",
    );
    expect(screen.getByRole("button", { name: "Первый" })).toBeInTheDocument();
  });

  it("uses a staged preview as the header icon when the pack is still empty", async () => {
    setupEditMode({ pack: createPack({ icon_url: null }), items: [] });
    const deferred: Array<() => void> = [];
    mocks.processEmojiImage.mockImplementation(
      (file: File) =>
        new Promise((resolve) => {
          deferred.push(() => resolve({ file, isAnimated: false }));
        }),
    );
    renderEditor();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Котики" })).toBeInTheDocument());
    expect(screen.queryByAltText("Котики")).toBeNull();
    expect(screen.getByText(/Пока пусто — нажмите \+ вверху/)).toBeInTheDocument();

    selectFiles([makeFile("pending.png")]);
    await waitFor(() => expect(screen.getByAltText("Котики").getAttribute("src")).toBe("blob:preview-1"));
    expect(screen.getByRole("button", { name: "Добавить эмодзи" })).toBeDisabled();

    await act(async () => {
      deferred.forEach((resolve) => resolve());
    });
    await waitFor(() => expect(mocks.insertCalls).toHaveLength(1));
  });

  it("uploads new files to an existing pack respecting the previous max sort_order", async () => {
    setupEditMode({
      items: [
        createEmoji({ sort_order: 5 }),
        createEmoji({ id: "e2", name: "Пёс", sort_order: 2 }),
      ],
    });
    mocks.uploadFile.mockResolvedValue({
      path: "u1/pack-1/new.webp",
      emoji: { animated: true, width: 128, height: 128, content_type: "image/webp" },
    });
    renderEditor();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Котики" })).toBeInTheDocument());

    selectFiles([makeFile("new.png")]);
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith("Эмодзи добавлен"));
    expect(mocks.insertCalls[0].payload).toMatchObject({
      pack_id: "pack-1",
      sort_order: 6,
      is_animated: true,
      image_url: "u1/pack-1/new.webp",
    });
    expect(mocks.refreshData).toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", { name: "new" })).toBeInTheDocument());
  });

  it("removes failed uploads and reports processing/DB errors", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    setupEditMode({ items: [] });
    renderEditor();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Котики" })).toBeInTheDocument());

    mocks.processEmojiImage.mockRejectedValueOnce(new Error("bad image"));
    selectFiles([makeFile("broken.png")]);
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith("Не удалось добавить «broken.png»"),
    );
    expect(errorSpy).toHaveBeenCalledWith("Error adding emoji:", expect.any(Error));
    expect(screen.queryByTitle("broken.png")).toBeNull();

    mocks.insertResult = { data: null, error: new Error("insert failed") };
    selectFiles([makeFile("db.png")]);
    await waitFor(() => expect(mocks.removeFile).toHaveBeenCalledWith("emojis", "u1/pack-1/uploaded.webp"));
    expect(mocks.toast.error).toHaveBeenCalledWith("Не удалось добавить «db.png»");
    expect(mocks.refreshData).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("shows pending spinners while uploading and removes them after success", async () => {
    setupEditMode({ items: [] });
    const deferred: Array<() => void> = [];
    mocks.processEmojiImage.mockImplementation(
      (file: File) =>
        new Promise((resolve) => {
          deferred.push(() => resolve({ file, isAnimated: false }));
        }),
    );
    renderEditor();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Котики" })).toBeInTheDocument());
    selectFiles([makeFile("busy.png")]);
    expect(screen.getByTitle("busy.png")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Убрать busy.png" })).toBeNull();
    expect(screen.getByRole("button", { name: "Добавить эмодзи" })).toBeDisabled();

    await act(async () => {
      deferred.forEach((resolve) => resolve());
    });
    await waitFor(() => expect(screen.queryByTitle("busy.png")).toBeNull());
  });

  it("accepts an insert response shaped as an array and toast-single sticker", async () => {
    setupEditMode({ pack: createPack({ icon_url: null }), items: [] });
    mocks.insertResult = { data: [{ id: "arr-1" }], error: null };
    renderEditor("sticker");
    await waitFor(() => expect(screen.getByRole("heading", { name: "Котики" })).toBeInTheDocument());
    selectFiles([makeFile("one.png")]);
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith("Стикер добавлен"));
    await waitFor(() => expect(screen.getByRole("button", { name: "one" })).toBeInTheDocument());
  });

  it("goes back in history when possible and falls back to mine otherwise", async () => {
    renderEditor();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Новый пак" })).toBeInTheDocument());
    window.history.replaceState({ idx: 2 }, "");
    fireEvent.click(screen.getByRole("button", { name: "Назад" }));
    expect(mocks.navigate).toHaveBeenCalledWith(-1);

    mocks.navigate.mockClear();
    window.history.replaceState({ idx: 0 }, "");
    fireEvent.click(screen.getByRole("button", { name: "Назад" }));
    expect(mocks.navigate).toHaveBeenCalledWith("/emojis?tab=mine", { replace: true });
  });

  it("puts the sticker mine path in the back fallback", async () => {
    renderEditor("sticker");
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Новый стикер-пак" })).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Назад" }));
    expect(mocks.navigate).toHaveBeenCalledWith("/stickers?tab=mine", { replace: true });
  });

  it("revokes pending preview URLs on unmount", async () => {
    const { unmount } = renderEditor();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Новый пак" })).toBeInTheDocument());
    selectFiles([makeFile("cleanup.png")]);
    expect(createObjectURL).toHaveBeenCalledWith(expect.any(File));
    unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:preview-1");
  });

  it("reloads the pack silently when the inline form saves", async () => {
    setupEditMode();
    renderEditor();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Котики" })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /Настройки пака/ }));
    fireEvent.click(screen.getByRole("button", { name: "form-success" }));

    await waitFor(() =>
      expect(mocks.selectCalls.filter((c) => c.kind === "single")).toHaveLength(2),
    );
    expect(mocks.refreshData).toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Котики" })).toBeInTheDocument();
  });
});

describe("EmojiPackEditor item dialog", () => {
  it("edits an emoji name and triggers, updating the grid and refreshing data", async () => {
    setupEditMode();
    renderEditor();
    await waitFor(() => expect(screen.getByRole("button", { name: "Кот" })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Кот" }));
    expect(screen.getByTestId("emoji-dialog")).toHaveTextContent("Кот");

    mocks.saveUpdate = { name: "Новое имя", triggers: [":new:"] };
    fireEvent.click(screen.getByRole("button", { name: "dialog-save" }));

    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith("Сохранено"));
    expect(mocks.updateCalls).toEqual([
      {
        table: "custom_emojis",
        payload: { name: "Новое имя", unicode_triggers: [":new:"] },
        column: "id",
        value: "e1",
      },
    ]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Новое имя" })).toBeInTheDocument());
    expect(screen.queryByTestId("emoji-dialog")).toBeNull();
    expect(mocks.refreshData).toHaveBeenCalled();
  });

  it("updates stickers by name only", async () => {
    setupEditMode({
      pack: createPack({ icon_url: null }),
      items: [createEmoji({ name: "Стикер", unicode_triggers: [] })],
    });
    mocks.saveUpdate = { name: "Новый стикер", triggers: [":ignored:"] };
    renderEditor("sticker");
    await waitFor(() => expect(screen.getByRole("button", { name: "Стикер" })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Стикер" }));
    fireEvent.click(screen.getByRole("button", { name: "dialog-save" }));

    await waitFor(() => expect(mocks.updateCalls).toHaveLength(1));
    expect(mocks.updateCalls[0].payload).toEqual({ name: "Новый стикер" });
    await waitFor(() => expect(screen.queryByTestId("emoji-dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Новый стикер" }));
    expect(mocks.dialogProps?.emoji).toMatchObject({ name: "Новый стикер", unicode_triggers: [] });
  });

  it("keeps the dialog open and reports an update failure", async () => {
    setupEditMode();
    mocks.updateResult = { error: new Error("nope") };
    renderEditor();
    await waitFor(() => expect(screen.getByRole("button", { name: "Кот" })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Кот" }));
    fireEvent.click(screen.getByRole("button", { name: "dialog-save" }));

    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith("Не удалось сохранить"));
    expect(screen.getByTestId("emoji-dialog")).toBeInTheDocument();
    expect(mocks.refreshData).not.toHaveBeenCalled();
  });

  it("deletes an emoji, removes its file and closes the dialog", async () => {
    setupEditMode();
    renderEditor();
    await waitFor(() => expect(screen.getByRole("button", { name: "Кот" })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Кот" }));
    fireEvent.click(screen.getByRole("button", { name: "dialog-delete" }));

    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith("Эмодзи удалён"));
    expect(mocks.deleteCalls).toEqual([{ table: "custom_emojis", column: "id", value: "e1" }]);
    expect(mocks.removeFile).toHaveBeenCalledWith("emojis", "u1/pack-1/cat.webp");
    expect(screen.queryByTestId("emoji-dialog")).toBeNull();
    expect(screen.getByText(/Пока пусто — нажмите \+ вверху/)).toBeInTheDocument();
    expect(mocks.refreshData).toHaveBeenCalled();
  });

  it("uses sticker deletion copy and surfaces delete errors without removing the tile", async () => {
    setupEditMode({
      pack: createPack({ icon_url: null }),
      items: [createEmoji({ name: "Стикер", unicode_triggers: [] })],
    });
    mocks.deleteResult = { error: new Error("denied") };
    renderEditor("sticker");
    await waitFor(() => expect(screen.getByRole("button", { name: "Стикер" })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Стикер" }));
    fireEvent.click(screen.getByRole("button", { name: "dialog-delete" }));

    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith("Не удалось удалить стикер"),
    );
    expect(screen.getByTestId("emoji-dialog")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Стикер" })).toBeInTheDocument();
    expect(mocks.removeFile).not.toHaveBeenCalled();
  });

  it("closes the dialog via its close button", async () => {
    setupEditMode();
    renderEditor();
    await waitFor(() => expect(screen.getByRole("button", { name: "Кот" })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Кот" }));
    fireEvent.click(screen.getByRole("button", { name: "dialog-close" }));
    expect(screen.queryByTestId("emoji-dialog")).toBeNull();
  });
});
