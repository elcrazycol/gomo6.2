import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { POST_CARD_CLASS, PostCardShell, PostSourceChip } from "./PostCardChrome";

// Regression guard for the feed / wall / board cards.
//
// `content-visibility: auto` used to be applied here as an optimization, but it
// left re-rendered / fast-scrolled cards as blank boxes in Chromium — posts
// vanished from the feed until reload. Cards must stay normally laid out.
describe("POST_CARD_CLASS avoids content-visibility", () => {
  it("never skips post card layout", () => {
    expect(POST_CARD_CLASS).not.toContain("content-visibility");
    expect(POST_CARD_CLASS).not.toContain("contain-intrinsic-size");
  });

  it("keeps content-visibility off the rendered card root", () => {
    const { container } = render(
      <PostCardShell>
        <span>card body</span>
      </PostCardShell>,
    );
    const root = container.firstElementChild as HTMLElement;

    expect(root.className).not.toContain("content-visibility");
    expect(root.className).not.toContain("contain-intrinsic-size");
  });
});

// The source badge names the section / board / wall a post came from. It used
// to be an icon-only marker; in a mixed feed "where is this from?" was answered
// only on hover, so the label is now visible and still doubles as the tooltip
// and the accessible name.
describe("PostSourceChip", () => {
  const icon = <svg data-testid="source-icon" />;

  it("renders the label next to the icon and keeps it as the accessible name", () => {
    render(<PostSourceChip icon={icon} label="Смешное" />);

    const chip = screen.getByLabelText("Смешное");
    expect(chip).toHaveAttribute("title", "Смешное");
    expect(chip).toHaveTextContent("Смешное");
    expect(screen.getByTestId("source-icon")).toBeInTheDocument();
  });

  it("links to the route with the same label", () => {
    render(
      <MemoryRouter>
        <PostSourceChip icon={icon} label="в /general/" to="/general" />
      </MemoryRouter>,
    );

    const link = screen.getByLabelText("в /general/");
    expect(link).toHaveAttribute("href", "/general");
    expect(link).toHaveTextContent("в /general/");
  });
});
