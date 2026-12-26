import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, beforeEach, vi, beforeAll } from "vitest";
import React from "react";

// ─── Mocks ───────────────────────────────────────────────────────────────────

const { mockAuth, mockToast, mockInvalidate } = vi.hoisted(() => ({
  mockAuth: { getSession: vi.fn() },
  mockToast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), message: vi.fn() },
  mockInvalidate: vi.fn(),
}));

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

vi.mock("@/integrations/api/compat", () => ({
  api: { from: vi.fn(), auth: mockAuth },
}));
vi.mock("@/integrations/api/queryCache", () => ({ invalidateByPrefix: mockInvalidate }));
vi.mock("sonner", () => ({ toast: mockToast }));
vi.mock("@/utils/mediaUpload", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/mediaUpload")>();
  return { ...actual, uploadAttachments: vi.fn(), uploadEditedDataUrl: vi.fn() };
});
vi.mock("@/hooks/useTagsCatalog", () => ({
  useTagsCatalog: () => ({ tags: [], aliases: [], blocked: [] }),
  invalidateTagsCatalog: vi.fn(),
}));

vi.mock("@/components/GomoRichEditor", () => {
  const MockEditor = React.forwardRef(function MockEditor({ onChange, placeholder }: any, ref: React.Ref<unknown>) {
    const [value, setValue] = React.useState("");
    const valueRef = React.useRef("");
    valueRef.current = value;
    React.useImperativeHandle(ref, () => ({
      focus: () => {},
      insertText: () => {},
      insertEmoji: () => {},
      getEditor: () => ({
        isDestroyed: false,
        view: { dom: document.createElement("div") },
        getJSON: () =>
          valueRef.current
            ? { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: valueRef.current }] }] }
            : { type: "doc", content: [] },
      }),
    }));
    return (
      <textarea
        data-testid="composer-editor"
        placeholder={placeholder}
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          onChange({
            json: e.target.value
              ? { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: e.target.value }] }] }
              : { type: "doc", content: [] },
            text: e.target.value,
          });
        }}
      />
    );
  });
  return { GomoRichEditor: MockEditor, Toolbar: () => null };
});
vi.mock("@/components/emoji/EmojiPanel", () => ({ EmojiPanel: ({ children }: any) => <>{children}</> }));
vi.mock("@/components/Lightbox", () => ({ Lightbox: () => null }));

const mockNavigate = vi.fn();
vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual("react-router-dom");
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

let Component: any;

const publishPayload = () => {
  const call = mockFetch.mock.calls.find(([url]) => String(url).startsWith("/api/rpc/create_thread"));
  expect(call).toBeTruthy();
  return JSON.parse((call![1] as RequestInit).body as string);
};

describe("CreateThread (global topic, dedicated tag field)", () => {
  beforeAll(async () => {
    const mod = await import("./CreateThread");
    Component = mod.default;
  });

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mockAuth.getSession.mockResolvedValue({ data: { session: { access_token: "token-abc" } }, error: null });
    mockFetch.mockImplementation((url: string) => {
      if (String(url).startsWith("/api/rpc/create_thread")) {
        return Promise.resolve({ ok: true, status: 201, json: async () => ({ data: { id: "topic-1" } }) });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ data: null }) });
    });
  });

  it("opens the composer with a quiet tag field under the editor", async () => {
    render(<Component />);
    await waitFor(() => expect(screen.getByTestId("topic-composer")).toBeTruthy());
    expect(screen.getByTestId("topic-composer")).toBeTruthy();
    expect(screen.queryByText("Выберите раздел")).toBeNull();
    expect(screen.getByLabelText("Добавить тег")).toBeTruthy();
    expect(screen.getByTestId("topic-tags-field")).toBeTruthy();
    expect(screen.queryByPlaceholderText("Заголовок темы")).toBeNull();
  });

  it("publishes tags typed in the dedicated field, not #hashtags from the body", async () => {
    const user = userEvent.setup();
    render(<Component />);
    await waitFor(() => expect(screen.getByTestId("topic-composer")).toBeTruthy());

    await user.type(
      screen.getByTestId("composer-editor"),
      "смотри #meme и #Мой_тег, ещё #meme",
    );
    const tagInput = screen.getByLabelText("Добавить тег");
    await user.type(tagInput, "meme{Enter}");
    await user.type(tagInput, "Мой_тег{Enter}");
    expect(screen.getByText("#meme")).toBeTruthy();

    const publish = screen.getByRole("button", { name: "Опубликовать" });
    await waitFor(() => expect((publish as HTMLButtonElement).disabled).toBe(false));
    await user.click(publish);

    await waitFor(() => {
      const body = publishPayload();
      expect(body.section_id).toBeUndefined();
      expect(body.tags).toEqual(["meme", "Мой_тег"]);
      expect(body.title).toBeUndefined();
      expect(body.content).toBe("смотри #meme и #Мой_тег, ещё #meme");
    });
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith("/thread/topic-1", { replace: true }));
  });

  it("publishes with no tags when only hashtags are written in the body", async () => {
    const user = userEvent.setup();
    render(<Component />);
    await waitFor(() => expect(screen.getByTestId("topic-composer")).toBeTruthy());

    await user.type(screen.getByTestId("composer-editor"), "Просто текст #meme");
    await user.click(screen.getByRole("button", { name: "Опубликовать" }));

    await waitFor(() => expect(publishPayload().tags).toEqual([]));
  });

  it("adds comma-separated tags and lets the author remove a chip", async () => {
    const user = userEvent.setup();
    render(<Component />);
    await waitFor(() => expect(screen.getByTestId("topic-composer")).toBeTruthy());

    const tagInput = screen.getByLabelText("Добавить тег");
    await user.type(tagInput, "meme,art,");
    expect(screen.getByText("#meme")).toBeTruthy();
    expect(screen.getByText("#art")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Убрать тег meme" }));
    expect(screen.queryByText("#meme")).toBeNull();
    expect(screen.getByText("#art")).toBeTruthy();
  });

  it("closes back in-app and falls back to the feed on a direct visit", async () => {
    const user = userEvent.setup();

    const first = render(<Component />);
    await waitFor(() => expect(screen.getByTestId("topic-composer")).toBeTruthy());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith("/feed", { replace: true }));
    first.unmount();

    vi.clearAllMocks();
    window.history.pushState({}, "", "/create");
    render(<Component />);
    await waitFor(() => expect(screen.getByTestId("topic-composer")).toBeTruthy());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith(-1));
  });
});
