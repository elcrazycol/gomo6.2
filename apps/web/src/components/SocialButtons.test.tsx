import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const { state, toast } = vi.hoisted(() => {
  const toast = { success: vi.fn(), error: vi.fn() };
  const state = {
    relationshipMap: {} as Record<string, unknown>,
    follow: vi.fn(() => Promise.resolve()),
    unfollow: vi.fn(() => Promise.resolve()),
    sendFriendRequest: vi.fn(() => Promise.resolve()),
    acceptFriendRequest: vi.fn(() => Promise.resolve()),
    rejectFriendRequest: vi.fn(() => Promise.resolve()),
    cancelFriendRequest: vi.fn(() => Promise.resolve()),
    removeFriend: vi.fn(() => Promise.resolve()),
    checkStatus: vi.fn(() => Promise.resolve({ following: false, followsYou: false, friendship: "none", requestId: null })),
  };
  return { state, toast };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/stores/friendsStore", () => {
  const hook = () => state;
  return {
    useFriendsStore: Object.assign(hook, { getState: () => state }),
  };
});

import { FollowButton } from "./FollowButton";
import { FriendButton } from "./FriendButton";

describe("social action buttons", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.relationshipMap = {};
  });

  it("FollowButton follows without sending a friend request", async () => {
    render(<FollowButton userId="u-2" />);

    fireEvent.click(screen.getByRole("button", { name: "profile.follow" }));

    expect(state.follow).toHaveBeenCalledWith("u-2");
    expect(state.sendFriendRequest).not.toHaveBeenCalled();
  });

  it("FriendButton sends a friend request without following", async () => {
    render(<FriendButton userId="u-2" isOwnProfile={false} />);

    fireEvent.click(screen.getByRole("button", { name: "profile.addFriend" }));

    expect(state.sendFriendRequest).toHaveBeenCalledWith("u-2");
    expect(state.follow).not.toHaveBeenCalled();
  });

  it("FriendButton renders Accept / Decline for an incoming request", async () => {
    state.relationshipMap = {
      "u-2": { following: false, followsYou: false, friendship: "incoming", requestId: "req-1" },
    };
    render(<FriendButton userId="u-2" isOwnProfile={false} withLabel />);

    fireEvent.click(screen.getByRole("button", { name: /profile.acceptFriendRequest/ }));
    expect(state.acceptFriendRequest).toHaveBeenCalledWith("req-1", "u-2");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /profile.declineFriendRequest/ })).not.toBeDisabled(),
    );

    fireEvent.click(screen.getByRole("button", { name: /profile.declineFriendRequest/ }));
    expect(state.rejectFriendRequest).toHaveBeenCalledWith("req-1", "u-2");
  });
});
