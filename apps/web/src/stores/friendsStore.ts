import { create } from "zustand";
import { api } from "@/integrations/api/compat";
import { useLoadingBarStore } from "@/stores/loadingBarStore";

// In-flight status checks per user: the profile page and every mounted
// FriendButton/FollowButton ask for the same relationship on mount — they share
// one request.
const statusInFlight = new Map<string, Promise<Relationship>>();

/**
 * Friendship status from the viewer's perspective.
 * - `none`     — no friendship and no pending request
 * - `outgoing` — the viewer sent a request that is still pending
 * - `incoming` — the other user sent a request to the viewer
 * - `friends`  — confirmed friendship
 * - `self`     — the viewer is looking at their own profile
 */
export type FriendshipStatus = "none" | "outgoing" | "incoming" | "friends" | "self";

/**
 * Follows and friendships are independent:
 * - `following` — the viewer follows the other user (one-directional)
 * - `followsYou` — the other user follows the viewer
 * - `friendship` — explicit friendship / pending request state
 */
export interface Relationship {
  following: boolean;
  followsYou: boolean;
  friendship: FriendshipStatus;
  requestId?: string | null;
}

export const DEFAULT_RELATIONSHIP: Relationship = {
  following: false,
  followsYou: false,
  friendship: "none",
  requestId: null,
};

export interface Friend {
  friendship_id: string;
  user_id: string;
  /** Public number of the friend, for /profile/<n> links. */
  public_id?: number | null;
  username: string;
  display_name?: string | null;
  nickname_emoji_id?: string | null;
  avatar_url?: string | null;
  is_online: boolean;
}

/** A user in a follower/following/friends list. `is_friend` marks a confirmed friend. */
export interface SubscriptionUser {
  user_id: string;
  /** Public number of the user, for /profile/<n> links. */
  public_id?: number | null;
  username: string;
  display_name?: string | null;
  nickname_emoji_id?: string | null;
  avatar_url?: string | null;
  is_online: boolean;
  is_friend: boolean;
  subscribed_at: string;
}

/** One pending friend request row. `user_id` is the other side of the pair. */
export interface FriendRequestItem {
  id: string;
  user_id: string;
  public_id?: number | null;
  username: string;
  display_name?: string | null;
  nickname_emoji_id?: string | null;
  avatar_url?: string | null;
  is_online: boolean;
  created_at: string;
}

export interface FriendRequests {
  incoming: FriendRequestItem[];
  outgoing: FriendRequestItem[];
}

export interface SocialCounts {
  subscribers: number | null;
  subscriptions: number | null;
  friends: number | null;
}

interface FriendsStore {
  friends: Friend[];
  profileFriends: SubscriptionUser[];
  profileSubscribers: SubscriptionUser[];
  profileSubscriptions: SubscriptionUser[];
  /** Which profile the cached lists belong to (guards against showing a
   *  previous profile's list while the next one loads). */
  profileFriendsFor: string | null;
  profileSubscribersFor: string | null;
  profileSubscriptionsFor: string | null;
  /** Per-list request state. The panel renders skeletons while loading and a
   *  retry on error — the old code returned null and could leave the previous
   *  profile's rows on screen after a failure. */
  profileFriendsLoading: boolean;
  profileSubscribersLoading: boolean;
  profileSubscriptionsLoading: boolean;
  profileFriendsError: boolean;
  profileSubscribersError: boolean;
  profileSubscriptionsError: boolean;

  friendRequests: FriendRequests;
  friendRequestsLoaded: boolean;
  friendRequestsLoading: boolean;
  friendRequestsError: boolean;

  socialCounts: Record<string, SocialCounts>;

  relationshipMap: Record<string, Relationship>;
  isLoading: boolean;

  fetchFriends: () => Promise<void>;
  fetchProfileFriends: (userId: string) => Promise<void>;
  fetchProfileSubscribers: (userId: string) => Promise<void>;
  fetchProfileSubscriptions: (userId: string) => Promise<void>;
  fetchSocialCounts: (userId: string) => Promise<void>;
  fetchFriendRequests: () => Promise<void>;

  follow: (userId: string) => Promise<void>;
  unfollow: (userId: string) => Promise<void>;
  sendFriendRequest: (userId: string) => Promise<void>;
  acceptFriendRequest: (requestId: string, userId: string) => Promise<void>;
  rejectFriendRequest: (requestId: string, userId: string) => Promise<void>;
  cancelFriendRequest: (requestId: string, userId: string) => Promise<void>;
  removeFriend: (userId: string) => Promise<void>;

  checkStatus: (userId: string) => Promise<Relationship>;
  setRelationship: (userId: string, relationship: Partial<Relationship>) => void;
}

async function apiRequest(url: string, options?: RequestInit) {
  const { data: { session } } = await api.auth.getSession();
  const token = session?.access_token;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(options?.headers as Record<string, string> || {}),
  };
  const res = await fetch(url, { ...options, headers });
  return res.json();
}

function normalizeRelationship(data: Record<string, unknown> | undefined | null): Relationship {
  const rawFriendship = data?.friendship;
  let friendship: FriendshipStatus = "none";
  if (
    rawFriendship === "friends" ||
    rawFriendship === "outgoing" ||
    rawFriendship === "incoming" ||
    rawFriendship === "self"
  ) {
    friendship = rawFriendship;
  } else if (data?.status === "friends") {
    friendship = "friends";
  } else if (data?.status === "self") {
    friendship = "self";
  }
  const legacyFollowing = data?.status === "subscribed";
  return {
    following: typeof data?.following === "boolean" ? data.following : legacyFollowing,
    followsYou: Boolean(data?.followed_by ?? data?.follows_you),
    friendship,
    requestId: typeof data?.request_id === "string" && data.request_id ? data.request_id : null,
  };
}

/** Restore a relationship entry to its previous value (or drop it if there was none). */
function restoreRelationship(
  set: (fn: (state: FriendsStore) => Partial<FriendsStore>) => void,
  userId: string,
  prev?: Relationship,
) {
  if (prev) {
    set((state) => ({
      relationshipMap: { ...state.relationshipMap, [userId]: prev },
    }));
  } else {
    set((state) => {
      const { [userId]: _removed, ...rest } = state.relationshipMap;
      return { relationshipMap: rest };
    });
  }
}

export const useFriendsStore = create<FriendsStore>((set, get) => ({
  friends: [],
  profileFriends: [],
  profileSubscribers: [],
  profileSubscriptions: [],
  profileFriendsFor: null,
  profileSubscribersFor: null,
  profileSubscriptionsFor: null,
  profileFriendsLoading: false,
  profileSubscribersLoading: false,
  profileSubscriptionsLoading: false,
  profileFriendsError: false,
  profileSubscribersError: false,
  profileSubscriptionsError: false,

  friendRequests: { incoming: [], outgoing: [] },
  friendRequestsLoaded: false,
  friendRequestsLoading: false,
  friendRequestsError: false,

  socialCounts: {},

  relationshipMap: {},
  isLoading: false,

  fetchFriends: async () => {
    set({ isLoading: true });
    const { begin, end } = useLoadingBarStore.getState();
    begin();
    try {
      const resp = await apiRequest("/api/v1/friends");
      if (resp.success) {
        set({ friends: resp.data || [] });
      }
    } catch {
      // Silent
    } finally {
      end();
      set({ isLoading: false });
    }
  },

  fetchProfileFriends: async (userId: string) => {
    if (!userId) return;
    const switching = get().profileFriendsFor !== userId;
    set({
      profileFriendsFor: userId,
      profileFriendsLoading: true,
      profileFriendsError: false,
      ...(switching ? { profileFriends: [] } : {}),
    });
    try {
      const resp = await apiRequest(`/api/v1/friends?user_id=${userId}`);
      if (get().profileFriendsFor !== userId) return;
      if (resp?.success) {
        // Map to the shared list shape: every row here is a confirmed friend.
        set({
          profileFriends: (resp.data || []).map((f: Friend) => ({
            user_id: f.user_id,
            public_id: f.public_id,
            username: f.username,
            display_name: f.display_name,
            nickname_emoji_id: f.nickname_emoji_id,
            avatar_url: f.avatar_url,
            is_online: f.is_online,
            is_friend: true,
            subscribed_at: "",
          })),
        });
      } else {
        set({ profileFriends: [], profileFriendsError: true });
      }
    } catch {
      if (get().profileFriendsFor === userId) {
        set({ profileFriends: [], profileFriendsError: true });
      }
    } finally {
      if (get().profileFriendsFor === userId) set({ profileFriendsLoading: false });
    }
  },

  fetchProfileSubscribers: async (userId: string) => {
    if (!userId) return;
    // Readable by guests too when the owner's privacy allows everyone; the
    // endpoint is optional-auth and applies the same gate either way.
    const switching = get().profileSubscribersFor !== userId;
    // Claim the target BEFORE the request so a late answer for a profile the
    // viewer already left cannot overwrite the current one, and drop the old
    // rows when switching (a failed load must never leave the previous
    // profile's followers on screen).
    set({
      profileSubscribersFor: userId,
      profileSubscribersLoading: true,
      profileSubscribersError: false,
      ...(switching ? { profileSubscribers: [] } : {}),
    });
    const { begin, end } = useLoadingBarStore.getState();
    begin();
    try {
      const resp = await apiRequest(`/api/v1/follows/followers?user_id=${userId}`);
      if (get().profileSubscribersFor !== userId) return;
      if (resp?.success) set({ profileSubscribers: resp.data || [] });
      else set({ profileSubscribers: [], profileSubscribersError: true });
    } catch {
      if (get().profileSubscribersFor === userId) {
        set({ profileSubscribers: [], profileSubscribersError: true });
      }
    } finally {
      end();
      if (get().profileSubscribersFor === userId) set({ profileSubscribersLoading: false });
    }
  },

  fetchProfileSubscriptions: async (userId: string) => {
    if (!userId) return;
    const switching = get().profileSubscriptionsFor !== userId;
    set({
      profileSubscriptionsFor: userId,
      profileSubscriptionsLoading: true,
      profileSubscriptionsError: false,
      ...(switching ? { profileSubscriptions: [] } : {}),
    });
    const { begin, end } = useLoadingBarStore.getState();
    begin();
    try {
      const resp = await apiRequest(`/api/v1/follows/following?user_id=${userId}`);
      if (get().profileSubscriptionsFor !== userId) return;
      if (resp?.success) set({ profileSubscriptions: resp.data || [] });
      else set({ profileSubscriptions: [], profileSubscriptionsError: true });
    } catch {
      if (get().profileSubscriptionsFor === userId) {
        set({ profileSubscriptions: [], profileSubscriptionsError: true });
      }
    } finally {
      end();
      if (get().profileSubscriptionsFor === userId) set({ profileSubscriptionsLoading: false });
    }
  },

  fetchSocialCounts: async (userId: string) => {
    if (!userId) return;
    try {
      const resp = await apiRequest(`/api/v1/friends/counts?user_id=${userId}`);
      if (resp?.success && resp.data) {
        set((state) => ({
          socialCounts: { ...state.socialCounts, [userId]: resp.data as SocialCounts },
        }));
      }
    } catch {
      // Silent — counters simply do not render.
    }
  },

  fetchFriendRequests: async () => {
    set({ friendRequestsLoading: true, friendRequestsError: false });
    try {
      const resp = await apiRequest("/api/v1/friends/requests");
      if (resp?.success && resp.data) {
        const data = resp.data as Partial<FriendRequests>;
        set({
          friendRequests: {
            incoming: data.incoming || [],
            outgoing: data.outgoing || [],
          },
          friendRequestsLoaded: true,
        });
      } else {
        set({ friendRequestsLoaded: true, friendRequestsError: true });
      }
    } catch {
      set({ friendRequestsLoaded: true, friendRequestsError: true });
    } finally {
      set({ friendRequestsLoading: false });
    }
  },

  follow: async (userId: string) => {
    const prev = get().relationshipMap[userId];
    const base = prev ?? DEFAULT_RELATIONSHIP;
    set((state) => ({
      relationshipMap: {
        ...state.relationshipMap,
        [userId]: { ...base, following: true },
      },
    }));
    try {
      const resp = await apiRequest("/api/v1/follows", {
        method: "POST",
        body: JSON.stringify({ user_id: userId }),
      });
      if (!resp.success) {
        restoreRelationship(set, userId, prev);
        throw new Error(resp.error || "Failed");
      }
      if (get().socialCounts[userId]) void get().fetchSocialCounts(userId);
    } catch (e) {
      restoreRelationship(set, userId, prev);
      throw e;
    }
  },

  unfollow: async (userId: string) => {
    const prev = get().relationshipMap[userId];
    const base = prev ?? DEFAULT_RELATIONSHIP;
    set((state) => ({
      relationshipMap: {
        ...state.relationshipMap,
        [userId]: { ...base, following: false },
      },
    }));
    try {
      const resp = await apiRequest(`/api/v1/follows/${userId}`, {
        method: "DELETE",
      });
      if (!resp.success) {
        restoreRelationship(set, userId, prev);
        throw new Error(resp.error || "Failed");
      }
      if (get().socialCounts[userId]) void get().fetchSocialCounts(userId);
    } catch (e) {
      restoreRelationship(set, userId, prev);
      throw e;
    }
  },

  sendFriendRequest: async (userId: string) => {
    const prev = get().relationshipMap[userId];
    const base = prev ?? DEFAULT_RELATIONSHIP;
    set((state) => ({
      relationshipMap: {
        ...state.relationshipMap,
        [userId]: { ...base, friendship: "outgoing" },
      },
    }));
    try {
      const resp = await apiRequest("/api/v1/friends/requests", {
        method: "POST",
        body: JSON.stringify({ user_id: userId }),
      });
      if (!resp.success) {
        restoreRelationship(set, userId, prev);
        throw new Error(resp.error || "Failed");
      }
      const becameFriends = resp.data?.status === "friends" || Boolean(resp.data?.became_friends);
      if (becameFriends) {
        set((state) => ({
          relationshipMap: {
            ...state.relationshipMap,
            [userId]: { ...base, friendship: "friends", requestId: null },
          },
        }));
        if (get().friends.length > 0) void get().fetchFriends();
      } else {
        const requestId = resp.data?.request_id ?? null;
        const current = get().relationshipMap[userId] ?? base;
        set((state) => ({
          relationshipMap: {
            ...state.relationshipMap,
            [userId]: { ...current, friendship: "outgoing", requestId },
          },
        }));
      }
      if (get().socialCounts[userId]) void get().fetchSocialCounts(userId);
      if (get().friendRequestsLoaded) void get().fetchFriendRequests();
    } catch (e) {
      restoreRelationship(set, userId, prev);
      throw e;
    }
  },

  acceptFriendRequest: async (requestId: string, userId: string) => {
    const resp = await apiRequest(`/api/v1/friends/requests/${requestId}/accept`, {
      method: "POST",
    });
    if (!resp.success) throw new Error(resp.error || "Failed");
    const prev = get().relationshipMap[userId] ?? DEFAULT_RELATIONSHIP;
    set((state) => ({
      relationshipMap: {
        ...state.relationshipMap,
        [userId]: { ...prev, friendship: "friends", requestId: null },
      },
      friendRequests: {
        ...state.friendRequests,
        incoming: state.friendRequests.incoming.filter((r) => r.id !== requestId),
        outgoing: state.friendRequests.outgoing.filter((r) => r.id !== requestId),
      },
    }));
    if (get().friends.length > 0) void get().fetchFriends();
    if (get().socialCounts[userId]) void get().fetchSocialCounts(userId);
  },

  rejectFriendRequest: async (requestId: string, userId: string) => {
    const resp = await apiRequest(`/api/v1/friends/requests/${requestId}/reject`, {
      method: "POST",
    });
    if (!resp.success) throw new Error(resp.error || "Failed");
    const prev = get().relationshipMap[userId] ?? DEFAULT_RELATIONSHIP;
    set((state) => ({
      relationshipMap: {
        ...state.relationshipMap,
        [userId]: { ...prev, friendship: "none", requestId: null },
      },
      friendRequests: {
        ...state.friendRequests,
        incoming: state.friendRequests.incoming.filter((r) => r.id !== requestId),
        outgoing: state.friendRequests.outgoing.filter((r) => r.id !== requestId),
      },
    }));
  },

  cancelFriendRequest: async (requestId: string, userId: string) => {
    const resp = await apiRequest(`/api/v1/friends/requests/${requestId}`, {
      method: "DELETE",
    });
    if (!resp.success) throw new Error(resp.error || "Failed");
    const prev = get().relationshipMap[userId] ?? DEFAULT_RELATIONSHIP;
    set((state) => ({
      relationshipMap: {
        ...state.relationshipMap,
        [userId]: { ...prev, friendship: "none", requestId: null },
      },
      friendRequests: {
        ...state.friendRequests,
        incoming: state.friendRequests.incoming.filter((r) => r.id !== requestId),
        outgoing: state.friendRequests.outgoing.filter((r) => r.id !== requestId),
      },
    }));
  },

  removeFriend: async (userId: string) => {
    const prev = get().relationshipMap[userId];
    const prevFriends = get().friends;
    const prevProfileFriends = get().profileFriends;
    const base = prev ?? DEFAULT_RELATIONSHIP;
    set((state) => ({
      friends: state.friends.filter((f) => f.user_id !== userId),
      profileFriends: state.profileFriends.filter((f) => f.user_id !== userId),
      relationshipMap: {
        ...state.relationshipMap,
        [userId]: { ...base, friendship: "none", requestId: null },
      },
    }));
    try {
      const resp = await apiRequest(`/api/v1/friends/${userId}`, {
        method: "DELETE",
      });
      if (!resp.success) {
        set({ friends: prevFriends, profileFriends: prevProfileFriends });
        restoreRelationship(set, userId, prev);
        throw new Error(resp.error || "Failed");
      }
      if (get().socialCounts[userId]) void get().fetchSocialCounts(userId);
    } catch (e) {
      set({ friends: prevFriends, profileFriends: prevProfileFriends });
      restoreRelationship(set, userId, prev);
      throw e;
    }
  },

  checkStatus: async (userId: string): Promise<Relationship> => {
    const pending = statusInFlight.get(userId);
    if (pending) return pending;
    const run = (async (): Promise<Relationship> => {
      try {
        const resp = await apiRequest(`/api/v1/friends/status/${userId}`);
        if (resp.success) {
          const relationship = normalizeRelationship(resp.data);
          set((state) => ({
            relationshipMap: {
              ...state.relationshipMap,
              [userId]: relationship,
            },
          }));
          return relationship;
        }
      } catch {
        // Silent
      }
      return { ...DEFAULT_RELATIONSHIP };
    })();
    statusInFlight.set(userId, run);
    try {
      return await run;
    } finally {
      statusInFlight.delete(userId);
    }
  },

  setRelationship: (userId: string, relationship: Partial<Relationship>) => {
    set((state) => ({
      relationshipMap: {
        ...state.relationshipMap,
        [userId]: {
          ...(state.relationshipMap[userId] ?? DEFAULT_RELATIONSHIP),
          ...relationship,
        },
      },
    }));
  },
}));
