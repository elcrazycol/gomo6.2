import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { MotionConfig } from "motion/react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import DailyQuests, { formatAutoGranted } from "./DailyQuests";

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

vi.mock("react-router-dom", () => ({
  useParams: () => ({}),
  useNavigate: () => vi.fn(),
  Link: ({ to, children, className }: any) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
}));

vi.mock("@/components/PentagramLoader", () => ({
  PentagramLoader: () => <div data-testid="pentagram-loader">Loading...</div>,
}));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "profile-user-1" } }),
}));

const QUEST = (over: Record<string, unknown> = {}) => ({
  key: "daily_thread",
  name_key: "achievements.daily.daily_thread.name",
  desc_key: "achievements.daily.daily_thread.description",
  threshold: 1,
  progress: 1,
  completed: true,
  claimed: false,
  can_claim: true,
  xp: 40,
      rewards: [{ kind: "drops", amount: 10 }],
  ...over,
});

const DAILY = {
  day: "2026-10-31",
  quests: [
    QUEST(),
    QUEST({
      key: "daily_comment",
      name_key: "achievements.daily.daily_comment.name",
      desc_key: "achievements.daily.daily_comment.description",
      threshold: 1,
      progress: 0,
      completed: false,
      claimed: false,
      can_claim: false,
      xp: 40,
      rewards: [{ kind: "drops", amount: 10 }],
    }),
  ],
  unclaimed_count: 1,
  drops: 100,
};

function ok(data: unknown) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: () => Promise.resolve({ success: true, data }),
    text: () => Promise.resolve(JSON.stringify({ success: true, data })),
  };
}

function setupFetch(daily: unknown = DAILY) {
  mockFetch.mockImplementation((url: string, opts?: RequestInit) => {
    if (String(url).includes("/quests/daily/claim") && opts?.method === "POST") {
      return Promise.resolve(ok({ granted: [{ kind: "drops", amount: 10 }] }));
    }
    if (String(url).includes("/quests/daily")) {
      return Promise.resolve(ok(daily));
    }
    return Promise.resolve(ok([]));
  });
}

beforeEach(() => {
  mockFetch.mockReset();
});

function renderPage(props: { onClaimed?: () => void } = {}) {
  return render(
    <MotionConfig reducedMotion="always">
      <DailyQuests onClaimed={props.onClaimed} />
    </MotionConfig>,
  );
}

describe("DailyQuests page", () => {
  it("renders today's creative quests", async () => {
    setupFetch();
    renderPage();

    await waitFor(() => {
      expect(screen.getByText("Ежедневные")).toBeInTheDocument();
    });
    expect(screen.getByText("Создай 1 тему")).toBeInTheDocument();
    expect(screen.getByText("Напиши 1 комментарий")).toBeInTheDocument();
    // Retired social quests are gone.
    expect(screen.queryByText("Лайк-машина")).not.toBeInTheDocument();
    expect(screen.queryByText("Новые лица")).not.toBeInTheDocument();
  });

  it("claims a quest with one POST and seals the row", async () => {
    setupFetch();
    const onClaimed = vi.fn();
    renderPage({ onClaimed });

    await waitFor(() => {
      expect(screen.getByText("Создай 1 тему")).toBeInTheDocument();
    });
    fireEvent.click(screen.getAllByText("Забрать")[0]);

    await waitFor(() => {
      const posts = mockFetch.mock.calls.filter(
        ([url, opts]: any[]) =>
          typeof url === "string" &&
          url.includes("/quests/daily/claim") &&
          (opts as RequestInit)?.method === "POST",
      );
      expect(posts.length).toBe(1);
    });
    expect(await screen.findByText("Забрано")).toBeInTheDocument();
    expect(onClaimed).toHaveBeenCalledTimes(1);
  });

  it("formats the auto-grant toast line", () => {
    const t = (key: string, opts?: Record<string, unknown>) => {
      if (key === "quests.claimedDrops") return `+${opts?.count} ${opts?.label}`;
      if (key === "quests.chest") return "сундук";
      return "Вчерашнее долетело";
    };
    expect(formatAutoGranted(t, [{ kind: "drops", amount: 40 }])).toBe(
      "Вчерашнее долетело: +40 дропсов",
    );
    expect(formatAutoGranted(t, [])).toBeNull();
  });

  it("marks the day as seen so the quests button drops its «!»", async () => {
    const store: Record<string, string> = {};
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => {
        store[k] = v;
      },
      removeItem: (k: string) => {
        delete store[k];
      },
    });
    setupFetch();
    renderPage();

    await waitFor(() => {
      expect(screen.getByText("Создай 1 тему")).toBeInTheDocument();
    });
    expect(store["daily:seen:profile-user-1"]).toBe("2026-10-31");
  });
});
