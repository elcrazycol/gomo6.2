import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { toast } from "sonner";

const { mockRawRequest, publish, openViewer } = vi.hoisted(() => ({
  mockRawRequest: vi.fn(),
  publish: vi.fn(),
  openViewer: vi.fn(),
}));

vi.mock("@/integrations/api/client", () => ({
  apiClient: { rawRequest: (...args: any[]) => mockRawRequest(...args) },
}));
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "u-1", username: "alice" } }),
}));
vi.mock("@/stores/storiesStore", () => ({
  useStoriesStore: (selector: (s: any) => unknown) =>
    selector({ publish, publishing: false, openViewer }),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import Wrapped from "./Wrapped";

const stats = {
  year: 2026,
  generated_at: "2026-12-27T00:00:00Z",
  threads: 4,
  thread_replies: 12,
  wall_posts: 3,
  wall_comments: 5,
  posts: 7,
  comments: 17,
  likes_received: 20,
  likes_given: 8,
  friends_made: 2,
  gifts_received: 1,
  gifts_sent: 3,
  drops_earned: 150,
  drops_spent: 45,
  active_days: 40,
  best_streak: 6,
  top_board_name: "Технологии",
  top_board_slug: "tech",
  top_board_threads: 3,
};

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/wrapped?year=2026"]}>
      <Wrapped />
    </MemoryRouter>,
  );
}

describe("Wrapped page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRawRequest.mockResolvedValue({ success: true, data: stats });
    publish.mockImplementation(async (input: any) => ({
      id: "story-1",
      owner_type: input.owner_type,
      owner_id: "u-1",
      kind: input.kind,
      text: input.text,
      privacy: input.privacy,
    }));
  });

  it("loads the owner-only wrapped summary and shows the intro slide", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: /Итоги года g6 — 2026/i })).toBeInTheDocument();
    });
    expect(mockRawRequest).toHaveBeenCalledWith("/api/v1/wrapped?year=2026");
    expect(screen.queryByText(/сообщени/i)).not.toBeInTheDocument();
  });

  it("navigates interactive slides with the next button and keyboard", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => expect(screen.getByRole("heading", { name: /Итоги года g6 — 2026/i })).toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "Далее" }));
    expect(await screen.findByText("Твои записи за год")).toBeInTheDocument();
    expect(screen.getByText("записей")).toBeInTheDocument();

    await user.keyboard("{ArrowRight}");
    expect(await screen.findByText("Отклик и ритм")).toBeInTheDocument();

    await user.keyboard("{ArrowRight}");
    expect(await screen.findByText("Дропсы")).toBeInTheDocument();
    expect(screen.getByText("потрачено")).toBeInTheDocument();
  });

  it("publishes the final card as a wrapped text story with the chosen audience", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => expect(screen.getByRole("heading", { name: /Итоги года g6 — 2026/i })).toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "Слайд 5 из 5" }));
    expect(await screen.findByRole("heading", { name: "Итоги года g6" })).toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: "Только я" }));
    await user.click(screen.getByRole("button", { name: "Опубликовать в историю" }));

    await waitFor(() => {
      expect(publish).toHaveBeenCalledWith(
        expect.objectContaining({
          owner_type: "user",
          kind: "text",
          privacy: "only_me",
          text_style: { preset: "graphite", align: "left", template: "wrapped", year: 2026 },
          text: expect.stringContaining("Записей: 7"),
        }),
        { ownerType: "user", ownerId: "u-1", ownerName: "alice" },
      );
    });
    expect(toast.success).toHaveBeenCalledWith("История опубликована");
    expect(openViewer).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: "u-1", storyId: "story-1", origin: "wrapped" }),
    );
  });
});
