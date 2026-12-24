import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { captured } = vi.hoisted(() => ({
  captured: { props: null as Record<string, unknown> | null },
}));

vi.mock("next-themes", () => ({ useTheme: () => ({ theme: "dark" }) }));
vi.mock("sonner", () => ({
  Toaster: (props: Record<string, unknown>) => {
    captured.props = props;
    return null;
  },
  toast: vi.fn(),
}));

import { Toaster } from "./sonner";

describe("Toaster defaults", () => {
  beforeEach(() => {
    captured.props = null;
  });

  it("renders notifications at the top with quick auto-close, a close button and any-direction swipe", () => {
    render(<Toaster />);
    expect(captured.props).toMatchObject({
      position: "top-center",
      duration: 2200,
      closeButton: true,
      swipeDirections: ["top", "right", "bottom", "left"],
    });
  });
});
