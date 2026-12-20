import { describe, it, expect } from "vitest";
import i18n from "@/i18n";
import { notificationLink, isWallNotification, notificationTitle, interpolateNotification } from "./notifications";
import type { Notification } from "@/integrations/api/client";

const base = {
  id: "n1",
  user_id: "me",
  type: "like",
  title: "t",
  message: "",
  is_read: false,
  created_at: "2025-01-01T00:00:00Z",
} satisfies Notification;

describe("notificationLink", () => {
  it("links wall events to the wall post page", () => {
    const n: Notification = {
      ...base,
      type: "wall_comment",
      related_wall_post_id: "post-1",
      related_wall_user_id: "wall-owner",
    };
    expect(notificationLink(n)).toBe("/profile/wall-owner/wall/post-1");
  });

  it("falls back to the recipient's own wall when wall owner is missing", () => {
    const n: Notification = {
      ...base,
      type: "wall_post",
      related_wall_post_id: "post-2",
      user_id: "me",
    };
    expect(notificationLink(n)).toBe("/profile/me/wall/post-2");
  });

  it("links friend events to the actor profile", () => {
    const n: Notification = { ...base, type: "friend_request", related_user_id: "alice" };
    expect(notificationLink(n)).toBe("/profile/alice");
  });

  it("links thread events via slug when provided", () => {
    const n: Notification = { ...base, type: "reply", related_thread_id: "t1" };
    expect(notificationLink(n, "b")).toBe("/g/b/thread/t1");
  });

  it("links board-less (global) thread events directly", () => {
    const n: Notification = { ...base, type: "reply", related_thread_id: "t1" };
    expect(notificationLink(n)).toBe("/thread/t1");
  });

  it("falls back to # for notifications with no target", () => {
    expect(notificationLink({ ...base, type: "unknown_type" })).toBe("#");
  });
});

describe("isWallNotification", () => {
  it("recognizes wall event types", () => {
    expect(isWallNotification("wall_post_like")).toBe(true);
    expect(isWallNotification("like")).toBe(false);
  });
});

describe("notificationTitle", () => {
  it("replaces literal community interpolation variables defensively", () => {
    const n: Notification = {
      ...base,
      type: "like",
      related_post_id: "p1",
      params: { actor: "alice" },
    };
    const rawT = (() => "@{{actor}} liked your post") as typeof i18n.t;
    expect(notificationTitle(n, rawT)).toBe("@alice liked your post");
  });

  it("resolves actor placeholders in legacy rows without params", () => {
    const n: Notification = {
      ...base,
      type: "like",
      related_post_id: "p1",
      title: "@{{actor}} liked your post",
    };
    const rawT = (() => "unused") as typeof i18n.t;
    expect(notificationTitle(n, rawT, "alice")).toBe("@alice liked your post");
  });

  it("interpolates all notification variable names", () => {
    expect(interpolateNotification("@{{actor}} · {{count}} · {{gift}}", {
      actor: "alice",
      count: 2,
      gift_name: "Rose",
    })).toBe("@alice · 2 · Rose");
  });

  const t = i18n.t.bind(i18n);

  it("renders a post-like from params", () => {
    const n: Notification = {
      ...base,
      type: "like",
      related_post_id: "p1",
      params: { actor: "alice" },
    };
    expect(notificationTitle(n, t)).toBe("@alice апвоутнул(а) ваш пост");
  });

  it("renders a thread-like when there is no related post", () => {
    const n: Notification = {
      ...base,
      type: "like",
      related_thread_id: "t1",
      params: { actor: "alice" },
    };
    expect(notificationTitle(n, t)).toBe("@alice апвоутнул(а) вашу запись");
  });

  it("renders a wall-like burst with a count", () => {
    const n: Notification = {
      ...base,
      type: "wall_post_like",
      params: { actor: "alice", count: 2 },
    };
    expect(notificationTitle(n, t)).toBe("@alice апвоутнул(а) 2 из ваших записей");
  });

  it("renders downvote notifications for posts, threads and wall bursts", () => {
    const post = {
      ...base,
      type: "like" as const,
      related_post_id: "p1",
      params: { actor: "alice", downvote: true },
    };
    expect(notificationTitle(post, t)).toBe("@alice даунвоутнул(а) ваш пост");

    const thread = {
      ...base,
      type: "like" as const,
      related_thread_id: "t1",
      params: { actor: "alice", downvote: true },
    };
    expect(notificationTitle(thread, t)).toBe("@alice даунвоутнул(а) вашу запись");

    const wall = {
      ...base,
      type: "wall_post_like" as const,
      params: { actor: "alice", count: 2, downvote: true },
    };
    expect(notificationTitle(wall, t)).toBe("@alice даунвоутнул(а) 2 из ваших записей");

    const wallSingle = {
      ...base,
      type: "wall_post_like" as const,
      params: { actor: "alice", downvote: true },
    };
    expect(notificationTitle(wallSingle, t)).toBe("@alice даунвоутнул(а) вашу запись");
  });

  it("renders an anonymous gift without an actor handle", () => {
    const n: Notification = {
      ...base,
      type: "gift_received",
      params: { anonymous: true, gift_name: "Роза" },
    };
    expect(notificationTitle(n, t)).toBe("🎁 Аноним подарил(а) вам Роза");
  });

  it("renders a friend request from params", () => {
    const n: Notification = {
      ...base,
      type: "friend_request",
      params: { actor: "bob" },
    };
    expect(notificationTitle(n, t)).toBe("@bob хочет добавить вас в друзья");
  });

  it("links milestones to the quests page and awards to the profile", () => {
    expect(notificationLink({ ...base, type: "achievement_unlock" })).toBe("/achievements/me");
    expect(notificationLink({ ...base, type: "award_granted" })).toBe("/profile/me");
    expect(notificationLink({ ...base, type: "award_revoked" })).toBe("/profile/me");
  });

  it("names the unlocked milestone level from the catalog", () => {
    const n: Notification = {
      ...base,
      type: "achievement_unlock",
      params: { group_key: "entries", level: 2 },
    };
    expect(notificationTitle(n, t)).toBe("@AutoGuy сообщает вам о выполнении следующего квеста:");
  });

  it("formats the dynamic tenure milestone name", () => {
    const n: Notification = {
      ...base,
      type: "achievement_unlock",
      params: { group_key: "tenure", level: 3 },
    };
    expect(notificationTitle(n, t)).toBe("@AutoGuy сообщает вам о выполнении следующего квеста:");
  });

  it("falls back to a generic milestone title for unknown groups", () => {
    const n: Notification = {
      ...base,
      type: "achievement_unlock",
      params: { group_key: "mystery", level: 1 },
    };
    expect(notificationTitle(n, t)).toBe("@AutoGuy сообщает вам о выполнении следующего квеста:");
  });

  it("names a granted award and a revoked award", () => {
    const granted: Notification = {
      ...base,
      type: "award_granted",
      params: { award_key: "award_bughunter", reason: "Found it", actor: "ann" },
    };
    expect(notificationTitle(granted, t)).toBe("@ann выдал вам награду «Баг-хантер»");

    const grantedSystem: Notification = {
      ...base,
      type: "award_granted",
      params: { award_key: "award_bughunter" },
    };
    expect(notificationTitle(grantedSystem, t)).toBe("Вам вручили награду «Баг-хантер»");

    const grantedTitle: Notification = {
      ...base,
      type: "award_granted",
      params: { award_key: "smertniy", award_title: "смертный", actor: "demo" },
    };
    expect(notificationTitle(grantedTitle, t)).toBe("@demo выдал вам награду «смертный»");

    const revoked: Notification = {
      ...base,
      type: "award_revoked",
      params: { award_key: "award_bughunter" },
    };
    expect(notificationTitle(revoked, t)).toBe("Награда «Баг-хантер» отозвана");
  });

  it("falls back to the baked title for legacy rows without params", () => {
    const n: Notification = { ...base, title: "legacy title" };
    expect(notificationTitle(n, t)).toBe("legacy title");
  });
});
