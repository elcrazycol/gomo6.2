import { describe, it, expect, vi, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, string>) =>
      key === "presence.lastSeen" ? `Был(а) в сети ${params?.time}` : key,
    i18n: { language: "ru" },
  }),
}));

import { OFFLINE_FADE_MS, PresenceDot, presenceDotColor } from "./PresenceDot";

describe("presenceDotColor", () => {
  const base = Date.parse("2026-01-01T12:00:00.000Z");

  it("is green while online", () => {
    expect(presenceDotColor(true, "2026-01-01T11:00:00.000Z", base)).toContain("hsl(142");
  });

  it("fades yellow → orange → red during the hour after going offline and then turns gray", () => {
    expect(presenceDotColor(false, new Date(base).toISOString(), base)).toContain("hsl(48.0");
    expect(presenceDotColor(false, new Date(base - OFFLINE_FADE_MS / 2).toISOString(), base)).toContain("hsl(24.0");
    expect(presenceDotColor(false, new Date(base - OFFLINE_FADE_MS + 1000).toISOString(), base)).toContain("hsl(0.0");
    expect(presenceDotColor(false, new Date(base - OFFLINE_FADE_MS).toISOString(), base)).toContain("hsl(220");
    expect(presenceDotColor(false, null, base)).toContain("hsl(220");
  });
});

describe("PresenceDot", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("hides entirely when presence is not visible", () => {
    const { container } = render(
      <PresenceDot isOnline={false} lastSeen={null} visible={false} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the last-seen line on hover and tap", () => {
    const lastSeen = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    render(<PresenceDot isOnline={false} lastSeen={lastSeen} />);
    const dot = screen.getByTestId("presence-dot");
    expect(dot).toHaveAttribute("aria-label", expect.stringContaining("Был(а) в сети"));

    fireEvent.pointerEnter(dot, { pointerType: "mouse" });
    expect(dot).toHaveAttribute("aria-expanded", "true");

    fireEvent.pointerLeave(dot, { pointerType: "mouse" });
    expect(dot).toHaveAttribute("aria-expanded", "false");

    act(() => {
      fireEvent.click(dot);
    });
    expect(dot).toHaveAttribute("aria-expanded", "true");
  });
});
