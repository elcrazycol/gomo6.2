import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { SupportLinks } from "./SupportLinks";

describe("SupportLinks", () => {
  it("renders compact bug and admin contact entries with full accessible names", () => {
    render(
      <MemoryRouter>
        <SupportLinks />
      </MemoryRouter>,
    );

    expect(screen.getByRole("link", { name: "Сообщить о баге" })).toHaveAttribute("href", "/tickets/bugs");
    expect(screen.getByRole("link", { name: "Связаться с администрацией" })).toHaveAttribute("href", "/tickets/admin");
    expect(screen.getByText("Баг")).toBeInTheDocument();
    expect(screen.getByText("Админ")).toBeInTheDocument();
  });
});
