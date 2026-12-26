import { describe, expect, it } from "vitest";
import { threadDisplayLabel, threadTitle } from "./threadDisplay";

describe("threadDisplay", () => {
  it("trims legacy titles and treats blank/absent titles as empty", () => {
    expect(threadTitle({ title: "  Старое название  " })).toBe("Старое название");
    expect(threadTitle({ title: "   ", content: "Текст" })).toBe("");
    expect(threadTitle({ title: null })).toBe("");
  });

  it("falls back to the body when there is no title", () => {
    expect(threadDisplayLabel({ title: "", content: "  Первая   строка\nвторая " })).toBe(
      "Первая строка вторая",
    );
    expect(threadDisplayLabel({ title: "", content: "x".repeat(120) }, "Запись", 20)).toBe(
      `${"x".repeat(20)}…`,
    );
    expect(threadDisplayLabel({ title: "", content: "" })).toBe("Без названия");
    expect(threadDisplayLabel({ title: "Заголовок", content: "Текст" })).toBe("Заголовок");
  });
});
