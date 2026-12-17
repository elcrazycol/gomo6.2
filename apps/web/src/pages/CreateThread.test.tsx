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

// Tag dictionary fixture: one trusted tag, one alias → trusted, one blocked.
vi.mock("@/hooks/useTagsCatalog", () => ({
  useTagsCatalog: () => ({
    tags: [
      { id: "tag-1", slug: "игры", name: "игры" },
      { id: "tag-2", slug: "музыка", name: "музыка" },
    ],
    aliases: [
      {
        slug: "гейминг",
        name: "гейминг",
        target_id: "tag-1",
        target_slug: "игры",
        target_name: "игры",
      },
    ],
    blocked: ["спам"],
  }),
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
vi.mock("@/components/EmojiPicker", () => ({ EmojiPicker: ({ children }: any) => <>{children}</> }));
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

describe("CreateThread (global topic with tags)", () => {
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

  it("opens the composer straight away with a tag input and no section picker", async () => {
    render(<Component />);
    await waitFor(() => expect(screen.getByPlaceholderText("Заголовок темы")).toBeTruthy());
    expect(screen.getByTestId("topic-composer")).toBeTruthy();
    expect(screen.queryByText("Выберите раздел")).toBeNull();
    expect(screen.getByLabelText("Добавить тег")).toBeTruthy();
    // Publishing a topic needs no section — title/body alone is enough.
    await userEvent.setup().type(screen.getByPlaceholderText("Заголовок темы"), "Тема");
    await userEvent.setup().type(screen.getByTestId("composer-editor"), "Текст");
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "Опубликовать" }) as HTMLButtonElement).disabled).toBe(false),
    );
  });

  it("picks a trusted tag from autocomplete and publishes it", async () => {
    const user = userEvent.setup();
    render(<Component />);
    await waitFor(() => expect(screen.getByPlaceholderText("Заголовок темы")).toBeTruthy());

    await user.type(screen.getByLabelText("Добавить тег"), "игр");
    await user.click(await screen.findByRole("button", { name: /#игры/ }));

    await user.type(screen.getByPlaceholderText("Заголовок темы"), "Моя тема");
    await user.type(screen.getByTestId("composer-editor"), "Текст темы");
    const publish = screen.getByRole("button", { name: "Опубликовать" });
    await waitFor(() => expect((publish as HTMLButtonElement).disabled).toBe(false));
    await user.click(publish);

    await waitFor(() => {
      const body = publishPayload();
      expect(body.section_id).toBeUndefined();
      expect(body.subsection_id).toBeUndefined();
      expect(body.tags).toEqual(["игры"]);
      expect(body.title).toBe("Моя тема");
      expect(body.content).toBe("Текст темы");
    });
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith("/thread/topic-1", { replace: true }));
    expect(localStorage.getItem("gomo6:topic-draft:new")).toBeNull();
  });

  it("creates a grey tag for an unknown word and sends it on publish", async () => {
    const user = userEvent.setup();
    render(<Component />);
    await waitFor(() => expect(screen.getByPlaceholderText("Заголовок темы")).toBeTruthy());

    const input = screen.getByLabelText("Добавить тег");
    await user.type(input, "Мой тег{Enter}");
    expect(screen.getByText("#Мой тег")).toBeTruthy();

    await user.type(screen.getByPlaceholderText("Заголовок темы"), "Тема");
    await user.type(screen.getByTestId("composer-editor"), "Текст");
    await user.click(screen.getByRole("button", { name: "Опубликовать" }));

    await waitFor(() => expect(publishPayload().tags).toEqual(["Мой тег"]));
  });

  it("replaces an alias with its trusted target", async () => {
    const user = userEvent.setup();
    render(<Component />);
    await waitFor(() => expect(screen.getByPlaceholderText("Заголовок темы")).toBeTruthy());

    await user.type(screen.getByLabelText("Добавить тег"), "гейминг{Enter}");
    expect(screen.getByText("#игры")).toBeTruthy();
    expect(screen.queryByText("#гейминг")).toBeNull();
  });

  it("refuses a blocked tag", async () => {
    const user = userEvent.setup();
    render(<Component />);
    await waitFor(() => expect(screen.getByPlaceholderText("Заголовок темы")).toBeTruthy());

    await user.type(screen.getByLabelText("Добавить тег"), "спам{Enter}");
    expect(mockToast.error).toHaveBeenCalledWith("Этот тег недоступен");
    expect(screen.queryByText("#спам")).toBeNull();
  });

  it("closes back in-app and falls back to the feed on a direct visit", async () => {
    const user = userEvent.setup();

    const first = render(<Component />);
    await waitFor(() => expect(screen.getByTestId("topic-composer")).toBeTruthy());
    await user.click(screen.getByRole("button", { name: "Закрыть" }));
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith("/feed", { replace: true }));
    first.unmount();

    vi.clearAllMocks();
    window.history.pushState({}, "", "/create");
    render(<Component />);
    await waitFor(() => expect(screen.getByTestId("topic-composer")).toBeTruthy());
    await user.click(screen.getByRole("button", { name: "Закрыть" }));
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith(-1));
  });
});
