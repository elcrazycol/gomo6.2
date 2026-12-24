import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ModerationShell } from "./ModerationShell";

vi.mock("react-router-dom", () => ({
  Link: ({ children, to, ...rest }: any) => <a href={to} {...rest}>{children}</a>,
}));

describe("ModerationShell", () => {
  it("shows one persistent section navigation and marks the active item", () => {
    render(
      <ModerationShell active="reports" isModerator>
        <p>content</p>
      </ModerationShell>,
    );

    expect(screen.getByRole("link", { name: "Очередь жалоб" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Апелляции" })).toHaveAttribute("href", "/moderation/appeals");
    expect(screen.getByRole("link", { name: "Журнал действий" })).toHaveAttribute("href", "/moderation/audit");
    expect(screen.queryByRole("link", { name: "Серые теги" })).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("shows admin-only sections for admins", () => {
    render(
      <ModerationShell active="tags" isAdmin isModerator>
        <p>content</p>
      </ModerationShell>,
    );

    expect(screen.getByRole("link", { name: "Серые теги" })).toHaveAttribute("aria-current", "page");
  });

  it("explains read-only mode for helpers", () => {
    render(
      <ModerationShell active="overview">
        <p>content</p>
      </ModerationShell>,
    );

    expect(screen.getByRole("status")).toHaveTextContent(/Режим просмотра/);
  });
});
