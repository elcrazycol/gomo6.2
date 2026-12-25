import { describe, it, expect } from "vitest";
import { hasBotCommand, splitBotCommands } from "./botCommands";

describe("splitBotCommands", () => {
  it("returns plain text untouched", () => {
    expect(splitBotCommands("Просто текст")).toEqual([
      { type: "text", content: "Просто текст" },
    ]);
  });

  it("finds commands at the start and after whitespace", () => {
    expect(splitBotCommands("/start")).toEqual([
      { type: "command", command: "/start" },
    ]);
    expect(splitBotCommands("Команды: /start и /help")).toEqual([
      { type: "text", content: "Команды: " },
      { type: "command", command: "/start" },
      { type: "text", content: " и " },
      { type: "command", command: "/help" },
    ]);
  });

  it("supports newlines and @bot suffixes", () => {
    expect(splitBotCommands("/start@demo_bot\n/help@demo_bot")).toEqual([
      { type: "command", command: "/start@demo_bot" },
      { type: "text", content: "\n" },
      { type: "command", command: "/help@demo_bot" },
    ]);
  });

  it("keeps trailing punctuation outside the command", () => {
    expect(splitBotCommands("Нажми /start, чтобы начать")).toEqual([
      { type: "text", content: "Нажми " },
      { type: "command", command: "/start" },
      { type: "text", content: ", чтобы начать" },
    ]);
  });

  it("ignores paths, lone slashes and overlong commands", () => {
    for (const text of ["/g/board", "/profile/user-1", "/", "/start@", "/" + "a".repeat(33)]) {
      expect(splitBotCommands(text)).toEqual([{ type: "text", content: text }]);
      expect(hasBotCommand(text)).toBe(false);
    }
  });

  it("detects commands", () => {
    expect(hasBotCommand("жми /start")).toBe(true);
    expect(hasBotCommand("обычный текст")).toBe(false);
  });
});
