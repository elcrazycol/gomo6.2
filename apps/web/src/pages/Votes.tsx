import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";

import { VoteUserRow } from "@/components/votes/VoteUserRow";
import { votesApi, type VoteDetails, type VoteKind } from "@/services/votesApi";
import { entityParam } from "@/utils/entityUrl";
import { getWallPostPath } from "@/utils/wallNormalizers";

const VOTE_KINDS: VoteKind[] = ["thread", "wall", "comment", "wall_comment"];

const asVoteKind = (raw: string | undefined): VoteKind | null =>
  raw && (VOTE_KINDS as string[]).includes(raw) ? (raw as VoteKind) : null;

interface ContentSummary {
  title: string;
  href: string | null;
}

const loadContentSummary = async (kind: VoteKind, id: string): Promise<ContentSummary | null> => {
  try {
    if (kind === "thread") {
      const response = await fetch(`/api/v1/threads/${encodeURIComponent(id)}`);
      if (!response.ok) return null;
      const json = (await response.json()) as { data?: Record<string, unknown> | null };
      const data = json.data;
      if (!data) return null;
      const param = entityParam({
        id: String(data.id ?? id),
        public_id: typeof data.public_id === "number" ? data.public_id : null,
      });
      const contentSnippet =
        typeof data.content === "string" ? data.content.replace(/\s+/g, " ").trim().slice(0, 80) : "";
      return {
        title:
          typeof data.title === "string" && data.title.trim()
            ? data.title
            : contentSnippet || "Запись",
        href: `/thread/${param}`,
      };
    }
    if (kind === "wall") {
      const response = await fetch(`/api/v1/profile_wall_posts?id=eq.${encodeURIComponent(id)}`);
      if (!response.ok) return null;
      const json = (await response.json()) as { data?: Record<string, unknown> | Record<string, unknown>[] | null };
      const row = Array.isArray(json.data) ? json.data[0] : json.data;
      if (!row) return null;
      const ownerId = typeof row.user_id === "string" ? row.user_id : "";
      const href = ownerId
        ? getWallPostPath(
            {
              id: ownerId,
              public_id: typeof row.user_public_id === "number" ? row.user_public_id : null,
            },
            {
              id: String(row.id ?? id),
              public_id: typeof row.public_id === "number" ? row.public_id : null,
            },
          )
        : null;
      return {
        title: typeof row.title === "string" && row.title.trim() ? row.title : "Запись на стене",
        href,
      };
    }
  } catch {
    // Summary is optional — the votes themselves still render.
  }
  return null;
};

export default function Votes() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { kind: kindParam, id = "" } = useParams<{ kind: string; id: string }>();
  const kind = asVoteKind(kindParam);

  const [details, setDetails] = useState<VoteDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [loadingMore, setLoadingMore] = useState<"up" | "down" | null>(null);
  const [summary, setSummary] = useState<ContentSummary | null>(null);

  useEffect(() => {
    if (!kind || !id) {
      setError(true);
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    setError(false);
    setDetails(null);
    setSummary(null);
    void votesApi
      .details(kind, id, { limit: 50 })
      .then((data) => {
        if (alive) setDetails(data);
      })
      .catch(() => {
        if (alive) setError(true);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    void loadContentSummary(kind, id).then((result) => {
      if (alive && result) setSummary(result);
    });
    return () => {
      alive = false;
    };
  }, [kind, id]);

  const loadMore = useCallback(
    async (side: "up" | "down") => {
      if (!kind || !id || !details || loadingMore) return;
      const current = side === "up" ? details.upvoters : details.downvoters;
      const existing = current?.users ?? [];
      if (!current?.has_more) return;
      setLoadingMore(side);
      try {
        const next = await votesApi.details(kind, id, {
          value: side === "up" ? 1 : -1,
          limit: 50,
          offset: existing.length,
        });
        const nextSide = side === "up" ? next.upvoters : next.downvoters;
        setDetails((prev) => {
          if (!prev) return prev;
          const merged = {
            users: [...existing, ...(nextSide?.users ?? [])],
            count: nextSide?.count ?? current?.count ?? 0,
            has_more: Boolean(nextSide?.has_more),
          };
          return {
            ...prev,
            vote_score: next.vote_score,
            upvotes_count: next.upvotes_count,
            downvotes_count: next.downvotes_count,
            ...(side === "up" ? { upvoters: merged } : { downvoters: merged }),
          };
        });
      } catch {
        // Keep the loaded page on failure.
      } finally {
        setLoadingMore(null);
      }
    },
    [details, id, kind, loadingMore],
  );

  if (loading) {
    return (
      <main className="mx-auto w-full max-w-2xl p-4">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {t("vote.votesLoading")}
        </div>
      </main>
    );
  }

  if (error || !details || !kind) {
    return (
      <main className="mx-auto w-full max-w-2xl space-y-3 p-4">
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          Назад
        </button>
        <p className="text-sm text-muted-foreground">{t("vote.votesNotFound")}</p>
      </main>
    );
  }

  const backHref = summary?.href ?? null;
  const renderSide = (side: "up" | "down") => {
    const data = side === "up" ? details.upvoters : details.downvoters;
    const users = data?.users ?? [];
    const isUp = side === "up";
    return (
      <section className="space-y-1">
        <h2 className="text-sm font-semibold">
          {isUp ? t("vote.upvotes") : t("vote.downvotes")}
        </h2>
        {users.length === 0 ? (
          <p className="py-1 text-sm text-muted-foreground">
            {isUp ? t("vote.votesEmptyUp") : t("vote.votesEmptyDown")}
          </p>
        ) : (
          <div>
            {users.map((user) => (
              <VoteUserRow key={`${side}-${user.id}`} user={user} />
            ))}
            {data?.has_more && (
              <button
                type="button"
                onClick={() => void loadMore(side)}
                disabled={loadingMore === side}
                className="mt-1 px-2.5 py-1.5 text-xs font-medium text-primary transition-colors hover:underline disabled:opacity-50"
              >
                {loadingMore === side ? t("vote.votesLoading") : t("vote.showMore")}
              </button>
            )}
          </div>
        )}
      </section>
    );
  };

  return (
    <main className="mx-auto w-full max-w-2xl space-y-6 p-4 pb-24">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          Назад
        </button>
        <h1 className="text-xl font-bold">{t("vote.votesTitle")}</h1>
      </div>

      {backHref ? (
        <Link to={backHref} className="inline-block text-sm font-medium text-primary hover:underline">
          {summary?.title || t("vote.backToPost")}
        </Link>
      ) : null}

      <div className="space-y-1 text-sm">
        <p>
          {t("vote.upvotes")}: <span className="font-semibold tabular-nums">{details.upvotes_count}</span>
        </p>
        <p>
          {t("vote.downvotes")}: <span className="font-semibold tabular-nums">{details.downvotes_count}</span>
        </p>
      </div>

      {renderSide("up")}
      {renderSide("down")}
    </main>
  );
}
