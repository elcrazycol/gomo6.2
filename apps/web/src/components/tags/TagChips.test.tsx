import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { TagChips } from "./TagChips";

vi.mock("@/components/NavigationLink", () => ({
  NavigationLink: ({ to, children, ...rest }: { to: string; children: React.ReactNode }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));

describe("TagChips", () => {
  it("links trusted tags and renders pending grey tags as non-clickable text", () => {
    render(
      <MemoryRouter>
        <TagChips
          tags={[
            { id: "1", slug: "игры", name: "игры", status: "trusted" },
            { id: "2", slug: "мой-тег", name: "мой тег", status: "pending" },
            { id: "3", slug: "скрытый", name: "скрытый", status: "rejected" },
          ]}
        />
      </MemoryRouter>,
    );

    const trusted = screen.getByText("#игры");
    expect(trusted.closest("a")).toHaveAttribute("href", "/tag/%D0%B8%D0%B3%D1%80%D1%8B");
    const pending = screen.getByText("#мой тег");
    expect(pending.closest("a")).toBeNull();
    expect(screen.queryByText("#скрытый")).toBeNull();
  });

  it("renders nothing for an empty list", () => {
    const { container } = render(
      <MemoryRouter>
        <TagChips tags={[]} />
      </MemoryRouter>,
    );
    expect(container.firstChild).toBeNull();
  });
});
