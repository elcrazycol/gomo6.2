import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { AttachmentProgressRing } from "./AttachmentProgressRing";

describe("AttachmentProgressRing", () => {
  it("exposes the real byte progress", () => {
    render(<AttachmentProgressRing percent={42} />);
    const ring = screen.getByRole("progressbar");
    expect(ring).toHaveAttribute("aria-valuenow", "42");
    expect(ring).toHaveAttribute("aria-label", "Загрузка 42%");
    expect(ring).toHaveTextContent("42");
  });

  it("clamps out-of-range values", () => {
    render(<AttachmentProgressRing percent={140} />);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");
  });

  it("can render without the dark plate for file cards", () => {
    render(<AttachmentProgressRing percent={10} inline />);
    expect(screen.getByRole("progressbar")).toHaveClass("is-inline");
  });
});
