import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { RichMessageContent } from "./RichMessageContent";
import { parseRichMessageContent, richMessagePlainText, isSafeRichUrl, richButtonKind } from "./core/richMessage";
import { messengerPlainPreview, messengerTextToCopy } from "./messengerRichTextUtils";

const copyMock = vi.fn((_text: string) => Promise.resolve(true));
vi.mock("@/utils/clipboard", () => ({ copyTextToClipboard: (text: string) => copyMock(text) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock("@/components/EmojiInline", () => ({
  EmojiInline: ({ emojiId }: { emojiId: string }) => <span data-testid="emoji">{emojiId}</span>,
}));

const fullDoc = {
  v: 1,
  blocks: [
    { type: "heading", level: 2, text: "Итоги недели" },
    { type: "paragraph", text: "Привет [b]мир[/b] и [e:em-1]" },
    {
      type: "list",
      ordered: false,
      items: [
        { text: "пункт один" },
        { text: "сделано", checked: true },
        { text: "не сделано", checked: false },
      ],
    },
    { type: "list", ordered: true, items: [{ text: "первый" }, { text: "второй" }] },
    { type: "quote", text: "Цитата", author: "Автор" },
    { type: "code", language: "go", text: 'fmt.Println("hi")' },
    { type: "divider" },
    { type: "image", url: "https://example.com/cat.jpg", caption: "Кот", credit: "Фото" },
    {
      type: "gallery",
      images: [
        { url: "https://example.com/1.jpg" },
        { url: "https://example.com/2.jpg", caption: "Второе" },
      ],
    },
    {
      type: "table",
      header: ["A", "B"],
      rows: [["1", "[b]2[/b]"]],
    },
    {
      type: "buttons",
      align: "center",
      buttons: [
        { text: "Сайт", url: "https://example.com", style: "success" },
        { text: "Ещё", callback_data: "more" },
        { text: "Копировать", copy_text: "copy me" },
        { text: "Поиск", switch_inline_query: "query" },
        { text: "Нельзя", disabled: true },
      ],
    },
  ],
};

describe("parseRichMessageContent", () => {
  it("parses canonical rich message JSON", () => {
    const doc = parseRichMessageContent(JSON.stringify(fullDoc));
    expect(doc).not.toBeNull();
    expect(doc!.blocks).toHaveLength(11);
  });

  it("returns null for plain text and malformed JSON", () => {
    expect(parseRichMessageContent("обычный текст")).toBeNull();
    expect(parseRichMessageContent('{"v":1,"blocks":')).toBeNull();
    expect(parseRichMessageContent('{"v":2,"blocks":[{"type":"paragraph","text":"x"}]}')).toBeNull();
    expect(parseRichMessageContent('{"v":1,"blocks":[]}')).toBeNull();
    expect(parseRichMessageContent(null)).toBeNull();
  });

  it("drops unsupported blocks", () => {
    const doc = parseRichMessageContent(
      JSON.stringify({ v: 1, blocks: [{ type: "unknown", text: "x" }, { type: "paragraph", text: "ok" }] }),
    );
    expect(doc!.blocks.map((b) => b.type)).toEqual(["paragraph"]);
  });
});

describe("richMessagePlainText", () => {
  it("extracts readable text without wire markup", () => {
    const plain = richMessagePlainText(parseRichMessageContent(JSON.stringify(fullDoc)));
    expect(plain).toContain("Итоги недели");
    expect(plain).toContain("Привет мир и");
    expect(plain).not.toContain("[b]");
    expect(plain).not.toContain("[e:");
  });

  it("truncates with an ellipsis", () => {
    const doc = parseRichMessageContent(JSON.stringify(fullDoc))!;
    const plain = richMessagePlainText(doc, 20);
    expect(plain.length).toBeLessThanOrEqual(21);
    expect(plain.endsWith("…")).toBe(true);
  });

  it("feeds previews and copy helpers", () => {
    const raw = JSON.stringify({ v: 1, blocks: [{ type: "heading", text: "Заголовок" }, { type: "paragraph", text: "Текст" }] });
    expect(messengerPlainPreview(raw)).toBe("Заголовок Текст");
    expect(messengerTextToCopy(raw)).toBe("Заголовок Текст");
  });
});

describe("rich URL and button safety", () => {
  it("allows only http(s) urls", () => {
    expect(isSafeRichUrl("https://example.com/a.jpg")).toBe("https://example.com/a.jpg");
    expect(isSafeRichUrl("http://example.com")).toBe("http://example.com");
    expect(isSafeRichUrl("javascript:alert(1)")).toBe("");
    expect(isSafeRichUrl("data:image/png;base64,AAA")).toBe("");
    expect(isSafeRichUrl("tg://emoji?id=1")).toBe("");
    expect(isSafeRichUrl("g6://emoji?id=1")).toBe("");
  });

  it("classifies button actions", () => {
    expect(richButtonKind({ text: "x", url: "https://e.com" })).toBe("url");
    expect(richButtonKind({ text: "x", web_app: { url: "https://e.com/app" } })).toBe("web_app");
    expect(richButtonKind({ text: "x", web_app: { url: "javascript:1" } })).toBe("none");
    expect(richButtonKind({ text: "x", url: "javascript:1" })).toBe("none");
    expect(richButtonKind({ text: "x", callback_data: "c" })).toBe("callback");
    expect(richButtonKind({ text: "x", copy_text: "c" })).toBe("copy");
    expect(richButtonKind({ text: "x", switch_inline_query: "" })).toBe("switch_inline");
    expect(richButtonKind({ text: "x", callback_data: "c", disabled: true })).toBe("disabled");
  });
});

describe("RichMessageContent", () => {
  it("renders every block type", () => {
    const doc = parseRichMessageContent(JSON.stringify(fullDoc))!;
    const { container } = render(<RichMessageContent doc={doc} messageId="m1" />);
    expect(screen.getByText("Итоги недели").tagName).toBe("H2");
    expect(container.querySelector(".rich-message-paragraph strong")?.textContent).toBe("мир");
    expect(screen.getByText("сделано")).toBeInTheDocument();
    expect(container.querySelectorAll(".rich-message-list")).toHaveLength(2);
    expect(container.querySelector(".rich-message-list.is-ordered")?.tagName).toBe("OL");
    const checkboxes = container.querySelectorAll<HTMLInputElement>(".rich-message-checkbox");
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes[0]).toBeChecked();
    expect(checkboxes[1]).not.toBeChecked();
    expect(screen.getByText("Автор")).toBeInTheDocument();
    expect(screen.getByText('fmt.Println("hi")')).toBeInTheDocument();
    expect(container.querySelector(".rich-message-code-language")?.textContent).toBe("go");
    expect(container.querySelector("hr.rich-message-divider")).toBeInTheDocument();
    expect(container.querySelectorAll(".rich-message-image")).toHaveLength(3);
    expect(container.querySelector(".rich-message-caption")?.textContent).toContain("Кот");
    expect(container.querySelector(".rich-message-table th")?.textContent).toBe("A");
    expect(container.querySelector(".rich-message-table td strong")?.textContent).toBe("2");
    expect(container.querySelector(".rich-message-buttons.is-center")).toBeInTheDocument();
    expect(container.querySelector(".rich-message-button.is-success")).toHaveAttribute("href", "https://example.com");
    expect(container.querySelector(".rich-message-button.is-success")).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByRole("button", { name: "Нельзя" })).toBeDisabled();
  });

  it("copies a rich code block on header-button or pre click", () => {
    copyMock.mockClear();
    const doc = parseRichMessageContent(JSON.stringify(fullDoc))!;
    const { container } = render(<RichMessageContent doc={doc} messageId="m1" />);
    fireEvent.click(container.querySelector(".rich-message-code-copy")!);
    expect(copyMock).toHaveBeenCalledWith('fmt.Println("hi")');
    fireEvent.click(container.querySelector(".rich-message-code-body")!);
    expect(copyMock).toHaveBeenCalledTimes(2);
  });

  it("copies inline [code] text inside rich paragraphs on click", () => {
    copyMock.mockClear();
    const doc = parseRichMessageContent(JSON.stringify({ v: 1, blocks: [{ type: "paragraph", text: "токен [code]abc123[/code]" }] }))!;
    render(<RichMessageContent doc={doc} messageId="m1" />);
    fireEvent.click(screen.getByRole("button", { name: "abc123" }));
    expect(copyMock).toHaveBeenCalledWith("abc123");
  });

  it("invokes callbacks for body buttons and inline query", () => {
    const doc = parseRichMessageContent(JSON.stringify(fullDoc))!;
    const onBotCallback = vi.fn();
    const onBotSwitchInline = vi.fn();
    render(
      <RichMessageContent
        doc={doc}
        messageId="m1"
        botUsername="demo_bot"
        onBotCallback={onBotCallback}
        onBotSwitchInline={onBotSwitchInline}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Ещё" }));
    expect(onBotCallback).toHaveBeenCalledWith("m1", "more");
    fireEvent.click(screen.getByRole("button", { name: "Поиск" }));
    expect(onBotSwitchInline).toHaveBeenCalledWith("demo_bot", "query");
  });

  it("never renders unsafe image or button URLs", () => {
    const doc = parseRichMessageContent(
      JSON.stringify({
        v: 1,
        blocks: [
          { type: "image", url: "javascript:alert(1)", caption: "bad" },
          { type: "buttons", buttons: [{ text: "Bad", url: "javascript:alert(1)" }] },
        ],
      }),
    )!;
    const { container } = render(<RichMessageContent doc={doc} messageId="m1" />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("a")).toBeNull();
    expect(screen.getByRole("button", { name: "Bad" })).toBeDisabled();
  });
});
describe("Rich v2 blocks", () => {
  it("renders thinking, math and document blocks", () => {
    const doc = parseRichMessageContent(JSON.stringify({
      v: 1,
      blocks: [
        { type: "thinking", text: "Проверяю факты" },
        { type: "code", language: "math", text: "\\frac{a}{b}" },
        { type: "document", url: "https://example.com/report.pdf", name: "report.pdf", mime: "application/pdf", size: 2048, caption: "Отчёт" },
      ],
    }))!;
    expect(doc).not.toBeNull();
    const { container } = render(<RichMessageContent doc={doc} messageId="m1" />);
    const thinking = container.querySelector(".rich-message-thinking");
    expect(thinking).not.toBeNull();
    expect(thinking?.getAttribute("aria-label")).toBe("Проверяю факты");
    expect(thinking?.querySelectorAll(".rich-message-thinking-dots i")).toHaveLength(3);
    expect(container.querySelector(".rich-message-math .math-frac")).not.toBeNull();
    const link = screen.getByRole("link", { name: /report\.pdf/i });
    expect(link.getAttribute("href")).toBe("https://example.com/report.pdf");
    expect(screen.getByText("Отчёт")).toBeTruthy();
  });

  it("allows root-relative rich media/button URLs but rejects protocol-relative", () => {
    expect(isSafeRichUrl("/storage/v1/object/emojis/rich/a.txt")).toBe("/storage/v1/object/emojis/rich/a.txt");
    expect(isSafeRichUrl("//evil.example/x")).toBe("");
    expect(isSafeRichUrl("javascript:alert(1)")).toBe("");
  });
});

describe("RichMessageContent deep links", () => {
  it("opens root-relative rich button URLs in the same tab (inline keyboard parity)", () => {
    const doc = parseRichMessageContent(JSON.stringify({
      v: 1,
      blocks: [{ type: "buttons", buttons: [{ text: "Открыть чат", url: "/messages?user=bot-1" }] }],
    }))!;
    render(<RichMessageContent doc={doc} messageId="m1" />);
    const link = screen.getByRole("link", { name: /Открыть чат/ });
    expect(link.getAttribute("href")).toBe("/messages?user=bot-1");
    expect(link.getAttribute("target")).toBeNull();
  });

  it("opens external rich button URLs in a new tab", () => {
    const doc = parseRichMessageContent(JSON.stringify({
      v: 1,
      blocks: [{ type: "buttons", buttons: [{ text: "Сайт", url: "https://gomo6.wtf" }] }],
    }))!;
    render(<RichMessageContent doc={doc} messageId="m1" />);
    const link = screen.getByRole("link", { name: /Сайт/ });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });
});

describe("RichMessageContent web_app buttons", () => {
  it("renders a web_app button and opens the app via callback", () => {
    const onBotWebApp = vi.fn();
    const doc = parseRichMessageContent(JSON.stringify({
      v: 1,
      blocks: [{ type: "buttons", buttons: [{ text: "Открыть приложение", web_app: { url: "https://app.example.com/mini" } }] }],
    }))!;
    render(<RichMessageContent doc={doc} messageId="m1" onBotWebApp={onBotWebApp} />);
    fireEvent.click(screen.getByRole("button", { name: /Открыть приложение/ }));
    expect(onBotWebApp).toHaveBeenCalledWith("https://app.example.com/mini", "Открыть приложение");
  });
});
