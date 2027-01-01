import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { BotReplyKeyboard } from "./BotReplyKeyboard";
import { MessageInlineKeyboard } from "./messages/MessageInlineKeyboard";

describe("web_app buttons", () => {
  it("BotReplyKeyboard opens a web_app button instead of sending its text", () => {
    const onPress = vi.fn();
    const onWebApp = vi.fn();
    render(
      <BotReplyKeyboard
        markup={{ reply_keyboard: [[{ text: "Открыть", web_app: { url: "https://app.example.com/mini" } }]] }}
        onPress={onPress}
        onWebApp={onWebApp}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Открыть/ }));
    expect(onWebApp).toHaveBeenCalledWith("https://app.example.com/mini", "Открыть");
    expect(onPress).not.toHaveBeenCalled();
  });

  it("MessageInlineKeyboard renders a web_app button and invokes onBotWebApp", () => {
    const onBotWebApp = vi.fn();
    const onBotCallback = vi.fn();
    render(
      <MessageInlineKeyboard
        keyboard={[[{ text: "Приложение", web_app: { url: "https://app.example.com/mini" } }]]}
        messageId="m1"
        onBotCallback={onBotCallback}
        onBotWebApp={onBotWebApp}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Приложение/ }));
    expect(onBotWebApp).toHaveBeenCalledWith("https://app.example.com/mini", "Приложение");
    expect(onBotCallback).not.toHaveBeenCalled();
  });
});
