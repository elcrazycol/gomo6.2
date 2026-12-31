import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { AdminBadge } from "./AdminBadge";

const mockGetCached = vi.fn();
const mockRequest = vi.fn();
const mockSubscribe = vi.fn(() => () => {});

vi.mock("@/utils/profileSummaryLoader", () => ({
  getCachedProfileSummary: (userId: unknown) => (mockGetCached as unknown as (id: unknown) => unknown)(userId),
  requestProfileSummary: (userId: unknown) => (mockRequest as unknown as (id: unknown) => unknown)(userId),
  subscribeProfileSummaries: (listener: unknown) =>
    (mockSubscribe as unknown as (l: unknown) => () => void)(listener),
}));

describe("AdminBadge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders nothing when user is not admin", async () => {
    mockGetCached.mockReturnValue(null);
    mockRequest.mockResolvedValue(null);

    const { container } = render(<AdminBadge userId="user-1" />);
    await waitFor(() => {
      expect(mockRequest).toHaveBeenCalledWith("user-1");
    });
    expect(container.innerHTML).toBe("");
  });

  it("renders admin icon when user is admin", async () => {
    mockGetCached.mockReturnValue(null);
    mockRequest.mockResolvedValue({ is_admin: true });

    render(<AdminBadge userId="user-1" />);
    await waitFor(() => {
      expect(screen.getByTestId("admin-badge")).toBeInTheDocument();
    });
    expect(screen.getByTestId("admin-badge").querySelector("[data-gomo6-mark]")).toBeInTheDocument();
  });

  it("labels the badge and shows the tooltip on hover / tap", async () => {
    mockGetCached.mockReturnValue({ is_admin: true });

    render(<AdminBadge userId="user-1" />);
    const badge = await screen.findByTestId("admin-badge");
    expect(badge).toHaveAttribute("aria-label", "Команда сайта");
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

    fireEvent.mouseEnter(badge);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Команда сайта");
    fireEvent.mouseLeave(badge);
    await waitFor(() => {
      expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    });

    fireEvent.pointerDown(badge, { pointerType: "touch" });
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Команда сайта");
  });

  it("uses cached profile data", async () => {
    mockGetCached.mockReturnValue({ is_admin: true });

    render(<AdminBadge userId="user-1" />);
    await waitFor(() => {
      expect(screen.getByTestId("admin-badge")).toBeInTheDocument();
    });
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("loads profile when cache miss", async () => {
    mockGetCached.mockReturnValue(null);
    mockRequest.mockResolvedValue(null);

    render(<AdminBadge userId="user-1" />);
    await waitFor(() => {
      expect(mockRequest).toHaveBeenCalledWith("user-1");
    });
  });
});
