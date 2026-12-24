import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { BotBadge } from "./BotBadge";

describe("BotBadge", () => {
  it("renders the bot mark with an accessible label", () => {
    render(<BotBadge />);
    const badge = screen.getByTestId("bot-badge");
    expect(badge).toHaveAttribute("aria-label", "бот");
    expect(badge).toHaveAttribute("data-bot-badge", "true");
    expect(badge.querySelector("svg")).toBeInTheDocument();
  });
});
