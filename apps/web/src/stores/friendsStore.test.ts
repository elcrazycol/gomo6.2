import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  useFriendsStore,
  DEFAULT_RELATIONSHIP,
  type Friend,
  type FriendRequestItem,
  type SubscriptionUser,
} from "./friendsStore";

const { mockGetSession } = vi.hoisted(() => ({
  mockGetSession: vi.fn(),
}));
vi.mock("@/integrations/api/compat", () => ({
  api: {
    auth: {
      getSession: (...args: unknown[]) => mockGetSession(...args),
    },
  },
}));

function jsonResponse(data: unknown, ok = true): Response {
  return {
    ok,
    json: async () => data,
  } as unknown as Response;
}

const friend: Friend = {
  friendship_id: "fs-1",
  user_id: "u-2",
  username: "bob",
  display_name: "Bob",
  is_online: true,
};

const subscriber: SubscriptionUser = {
  user_id: "u-2",
  username: "bob",
  display_name: "Bob",
  is_online: true,
  is_friend: false,
  subscribed_at: new Date().toISOString(),
};

const requestItem: FriendRequestItem = {
  id: "req-1",
  user_id: "u-2",
  username: "bob",
  display_name: "Bob",
  is_online: false,
  created_at: new Date().toISOString(),
};

describe("friendsStore", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.clearAllMocks();
    mockGetSession.mockResolvedValue({
      data: { session: { user: { id: "u-1" }, access_token: "token-abc" } },
      error: null,
    });
    vi.stubGlobal("fetch", fetchMock);
    useFriendsStore.setState({
      friends: [],
      profileFriends: [],
      profileSubscribers: [],
      profileSubscriptions: [],
      profileFriendsFor: null,
      profileSubscribersFor: null,
      profileSubscriptionsFor: null,
      profileFriendsError: false,
      profileSubscribersError: false,
      profileSubscriptionsError: false,
      profileFriendsLoading: false,
      profileSubscribersLoading: false,
      profileSubscriptionsLoading: false,
      friendRequests: { incoming: [], outgoing: [] },
      friendRequestsLoaded: false,
      friendRequestsLoading: false,
      friendRequestsError: false,
      socialCounts: {},
      relationshipMap: {},
      isLoading: false,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("has correct initial state", () => {
    const state = useFriendsStore.getState();
    expect(state.friends).toEqual([]);
    expect(state.profileFriends).toEqual([]);
    expect(state.profileSubscribers).toEqual([]);
    expect(state.profileSubscriptions).toEqual([]);
    expect(state.relationshipMap).toEqual({});
    expect(state.socialCounts).toEqual({});
    expect(state.friendRequests).toEqual({ incoming: [], outgoing: [] });
    expect(state.isLoading).toBe(false);
  });

  it("fetchFriends loads friends and attaches the auth header", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ success: true, data: [friend] }));

    await useFriendsStore.getState().fetchFriends();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/friends",
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer token-abc",
          "Content-Type": "application/json",
        }),
      }),
    );
    expect(useFriendsStore.getState().friends).toEqual([friend]);
    expect(useFriendsStore.getState().isLoading).toBe(false);
  });

  it("fetchProfileSubscribers loads followers from /follows/followers", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ success: true, data: [subscriber] }));

    await useFriendsStore.getState().fetchProfileSubscribers("u-2");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/follows/followers?user_id=u-2",
      expect.anything(),
    );
    expect(useFriendsStore.getState().profileSubscribers).toEqual([subscriber]);
  });

  it("fetchProfileSubscriptions loads following from /follows/following", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ success: true, data: [subscriber] }));

    await useFriendsStore.getState().fetchProfileSubscriptions("u-2");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/follows/following?user_id=u-2",
      expect.anything(),
    );
    expect(useFriendsStore.getState().profileSubscriptions).toEqual([subscriber]);
  });

  it("fetchProfileFriends loads confirmed friends and maps them to list rows", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        success: true,
        data: [{ ...friend, is_online: false, public_id: 42 }],
      }),
    );

    await useFriendsStore.getState().fetchProfileFriends("u-2");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/friends?user_id=u-2",
      expect.anything(),
    );
    expect(useFriendsStore.getState().profileFriends).toEqual([
      expect.objectContaining({
        user_id: "u-2",
        username: "bob",
        public_id: 42,
        is_friend: true,
        subscribed_at: "",
      }),
    ]);
  });

  it("fetchProfileSubscribers drops old rows when switching profiles", async () => {
    useFriendsStore.setState({ profileSubscribers: [subscriber], profileSubscribersFor: "u-1" });
    let resolveFetch: (value: unknown) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => { resolveFetch = resolve; }));

    const pending = useFriendsStore.getState().fetchProfileSubscribers("u-2");

    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
      expect(useFriendsStore.getState().profileSubscribers).toEqual([]);
      expect(useFriendsStore.getState().profileSubscribersFor).toBe("u-2");
      expect(useFriendsStore.getState().profileSubscribersLoading).toBe(true);
    });
    resolveFetch(jsonResponse({ success: true, data: [] }));
    await pending;
  });

  it("fetchProfileSubscribers clears the list and flags the error on failure", async () => {
    useFriendsStore.setState({ profileSubscribers: [subscriber], profileSubscribersFor: "u-1" });
    fetchMock.mockResolvedValue(jsonResponse({ success: false, error: "boom" }, false));

    await useFriendsStore.getState().fetchProfileSubscribers("u-2");

    const state = useFriendsStore.getState();
    expect(state.profileSubscribers).toEqual([]);
    expect(state.profileSubscribersError).toBe(true);
    expect(state.profileSubscribersLoading).toBe(false);
  });

  it("ignores a late response for a profile the viewer already left", async () => {
    let resolveSlow: (value: unknown) => void = () => {};
    fetchMock
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSlow = resolve; }))
      .mockResolvedValueOnce(jsonResponse({ success: true, data: [subscriber] }));

    const slow = useFriendsStore.getState().fetchProfileSubscribers("u-old");
    await Promise.resolve();
    await useFriendsStore.getState().fetchProfileSubscribers("u-new");

    resolveSlow(jsonResponse({ success: true, data: [{ ...subscriber, user_id: "u-stale" }] }));
    await slow;

    expect(useFriendsStore.getState().profileSubscribersFor).toBe("u-new");
    expect(useFriendsStore.getState().profileSubscribers).toEqual([subscriber]);
  });

  it("fetchProfileSubscribers also loads for guests (public profile lists)", async () => {
    mockGetSession.mockResolvedValue({ data: { session: null }, error: null });
    fetchMock.mockResolvedValue(jsonResponse({ success: true, data: [subscriber] }));

    await useFriendsStore.getState().fetchProfileSubscribers("u-2");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/follows/followers?user_id=u-2",
      expect.anything(),
    );
    expect(useFriendsStore.getState().profileSubscribers).toEqual([subscriber]);
  });

  it("fetchSocialCounts stores nullable counters", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ success: true, data: { subscribers: 12, subscriptions: 3, friends: null } }),
    );

    await useFriendsStore.getState().fetchSocialCounts("u-2");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/friends/counts?user_id=u-2",
      expect.anything(),
    );
    expect(useFriendsStore.getState().socialCounts["u-2"]).toEqual({
      subscribers: 12,
      subscriptions: 3,
      friends: null,
    });
  });

  it("fetchFriendRequests stores incoming and outgoing lists", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        success: true,
        data: { incoming: [requestItem], outgoing: [{ ...requestItem, id: "req-2" }] },
      }),
    );

    await useFriendsStore.getState().fetchFriendRequests();

    expect(fetchMock).toHaveBeenCalledWith("/api/v1/friends/requests", expect.anything());
    const state = useFriendsStore.getState();
    expect(state.friendRequestsLoaded).toBe(true);
    expect(state.friendRequests.incoming).toHaveLength(1);
    expect(state.friendRequests.outgoing).toHaveLength(1);
  });

  it("follow sets following without touching friendship", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ success: true, data: { status: "following" } }));

    await useFriendsStore.getState().follow("u-2");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/follows",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ user_id: "u-2" }),
      }),
    );
    expect(useFriendsStore.getState().relationshipMap["u-2"]).toEqual({
      ...DEFAULT_RELATIONSHIP,
      following: true,
    });
  });

  it("follow rolls back on failure", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ success: false, error: "denied" }));

    await expect(useFriendsStore.getState().follow("u-2")).rejects.toThrow("denied");

    expect(useFriendsStore.getState().relationshipMap["u-2"]).toBeUndefined();
  });

  it("unfollow clears following but keeps friendship", async () => {
    useFriendsStore.setState({
      relationshipMap: {
        "u-2": { following: true, followsYou: true, friendship: "friends", requestId: null },
      },
    });
    fetchMock.mockResolvedValue(jsonResponse({ success: true, data: {} }));

    await useFriendsStore.getState().unfollow("u-2");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/follows/u-2",
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(useFriendsStore.getState().relationshipMap["u-2"]).toEqual({
      following: false,
      followsYou: true,
      friendship: "friends",
      requestId: null,
    });
  });

  it("sendFriendRequest marks outgoing and stores the request id", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ success: true, data: { status: "pending", request_id: "req-1" } }),
    );

    await useFriendsStore.getState().sendFriendRequest("u-2");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/friends/requests",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ user_id: "u-2" }),
      }),
    );
    expect(useFriendsStore.getState().relationshipMap["u-2"]).toEqual({
      ...DEFAULT_RELATIONSHIP,
      friendship: "outgoing",
      requestId: "req-1",
    });
  });

  it("sendFriendRequest becomes friends on a cross-request auto-accept", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ success: true, data: { status: "friends", became_friends: true } }),
    );

    await useFriendsStore.getState().sendFriendRequest("u-2");

    expect(useFriendsStore.getState().relationshipMap["u-2"]?.friendship).toBe("friends");
    expect(useFriendsStore.getState().relationshipMap["u-2"]?.requestId).toBeNull();
  });

  it("sendFriendRequest rolls back on failure", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ success: false, error: "blocked" }));

    await expect(useFriendsStore.getState().sendFriendRequest("u-2")).rejects.toThrow("blocked");

    expect(useFriendsStore.getState().relationshipMap["u-2"]).toBeUndefined();
  });

  it("acceptFriendRequest becomes friends and removes the incoming request", async () => {
    useFriendsStore.setState({
      relationshipMap: { "u-2": { ...DEFAULT_RELATIONSHIP, friendship: "incoming", requestId: "req-1" } },
      friendRequests: { incoming: [requestItem], outgoing: [] },
    });
    fetchMock.mockResolvedValue(jsonResponse({ success: true, data: { status: "friends" } }));

    await useFriendsStore.getState().acceptFriendRequest("req-1", "u-2");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/friends/requests/req-1/accept",
      expect.objectContaining({ method: "POST" }),
    );
    const state = useFriendsStore.getState();
    expect(state.relationshipMap["u-2"]?.friendship).toBe("friends");
    expect(state.relationshipMap["u-2"]?.requestId).toBeNull();
    expect(state.friendRequests.incoming).toEqual([]);
  });

  it("rejectFriendRequest clears the incoming state", async () => {
    useFriendsStore.setState({
      relationshipMap: { "u-2": { ...DEFAULT_RELATIONSHIP, friendship: "incoming", requestId: "req-1" } },
      friendRequests: { incoming: [requestItem], outgoing: [] },
    });
    fetchMock.mockResolvedValue(jsonResponse({ success: true, data: { status: "rejected" } }));

    await useFriendsStore.getState().rejectFriendRequest("req-1", "u-2");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/friends/requests/req-1/reject",
      expect.objectContaining({ method: "POST" }),
    );
    expect(useFriendsStore.getState().relationshipMap["u-2"]?.friendship).toBe("none");
    expect(useFriendsStore.getState().friendRequests.incoming).toEqual([]);
  });

  it("cancelFriendRequest clears the outgoing state", async () => {
    useFriendsStore.setState({
      relationshipMap: { "u-2": { ...DEFAULT_RELATIONSHIP, friendship: "outgoing", requestId: "req-1" } },
      friendRequests: { incoming: [], outgoing: [requestItem] },
    });
    fetchMock.mockResolvedValue(jsonResponse({ success: true, data: { status: "cancelled" } }));

    await useFriendsStore.getState().cancelFriendRequest("req-1", "u-2");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/friends/requests/req-1",
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(useFriendsStore.getState().relationshipMap["u-2"]?.friendship).toBe("none");
    expect(useFriendsStore.getState().friendRequests.outgoing).toEqual([]);
  });

  it("removeFriend removes the friend and clears friendship but keeps following", async () => {
    useFriendsStore.setState({
      friends: [friend],
      profileFriends: [{ ...subscriber, is_friend: true }],
      relationshipMap: {
        "u-2": { following: true, followsYou: true, friendship: "friends", requestId: null },
      },
    });
    fetchMock.mockResolvedValue(jsonResponse({ success: true, data: { status: "removed" } }));

    await useFriendsStore.getState().removeFriend("u-2");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/friends/u-2",
      expect.objectContaining({ method: "DELETE" }),
    );
    const state = useFriendsStore.getState();
    expect(state.friends).toEqual([]);
    expect(state.profileFriends).toEqual([]);
    expect(state.relationshipMap["u-2"]).toEqual({
      following: true,
      followsYou: true,
      friendship: "none",
      requestId: null,
    });
  });

  it("removeFriend restores previous state on failure", async () => {
    useFriendsStore.setState({
      friends: [friend],
      relationshipMap: {
        "u-2": { following: true, followsYou: true, friendship: "friends", requestId: null },
      },
    });
    fetchMock.mockResolvedValue(jsonResponse({ success: false, error: "boom" }));

    await expect(useFriendsStore.getState().removeFriend("u-2")).rejects.toThrow("boom");

    expect(useFriendsStore.getState().friends).toEqual([friend]);
    expect(useFriendsStore.getState().relationshipMap["u-2"]).toEqual({
      following: true,
      followsYou: true,
      friendship: "friends",
      requestId: null,
    });
  });

  it("checkStatus stores follow flags and friendship status", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        success: true,
        data: { following: true, followed_by: false, friendship: "outgoing", request_id: "req-1" },
      }),
    );

    const rel = await useFriendsStore.getState().checkStatus("u-2");

    expect(rel).toEqual({
      following: true,
      followsYou: false,
      friendship: "outgoing",
      requestId: "req-1",
    });
    expect(useFriendsStore.getState().relationshipMap["u-2"]).toEqual(rel);
  });

  it("checkStatus returns the default relationship on failure", async () => {
    fetchMock.mockRejectedValue(new Error("network"));

    const rel = await useFriendsStore.getState().checkStatus("u-2");

    expect(rel).toEqual(DEFAULT_RELATIONSHIP);
  });

  it("setRelationship merges into the map", () => {
    useFriendsStore.getState().setRelationship("u-2", { friendship: "incoming", requestId: "req-9" });

    expect(useFriendsStore.getState().relationshipMap["u-2"]).toEqual({
      ...DEFAULT_RELATIONSHIP,
      friendship: "incoming",
      requestId: "req-9",
    });
  });
});
