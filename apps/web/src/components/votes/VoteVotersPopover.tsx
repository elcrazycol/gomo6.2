import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowRight } from "lucide-react";

import { usePopoverPositionForElement } from "@/lib/popoverPosition";
import { VoteUserRow } from "@/components/votes/VoteUserRow";
import { votesApi, type VoteUser } from "@/services/votesApi";
import type { VoteKind } from "@/services/votesApi";

interface VoteVotersPopoverProps {
  kind: VoteKind;
  targetId: string;
  side: "up" | "down";
  anchor: HTMLElement;
  onClose: () => void;
}

/** Long-press panel: who upvoted/downvoted this content, like the reactions
 * audience panel, with a link to the full votes page. */
export const VoteVotersPopover = ({
  kind,
  targetId,
  side,
  anchor,
  onClose,
}: VoteVotersPopoverProps) => {
  const { t } = useTranslation();
  const panelRef = useRef<HTMLDivElement>(null);
  const position = usePopoverPositionForElement(true, anchor, 288);
  const [users, setUsers] = useState<VoteUser[]>([]);
  const [count, setCount] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(false);
    setUsers([]);
    setHasMore(false);
    void votesApi
      .details(kind, targetId, { value: side === "up" ? 1 : -1, limit: 20 })
      .then((data) => {
        if (!alive) return;
        const list = side === "up" ? data.upvoters : data.downvoters;
        setUsers(list?.users ?? []);
        setCount(list?.count ?? (side === "up" ? data.upvotes_count : data.downvotes_count));
        setHasMore(Boolean(list?.has_more));
      })
      .catch(() => {
        if (alive) setError(true);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [kind, targetId, side]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (panelRef.current && !panelRef.current.contains(event.target as Node)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  const loadMore = async () => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const data = await votesApi.details(kind, targetId, {
        value: side === "up" ? 1 : -1,
        limit: 20,
        offset: users.length,
      });
      const list = side === "up" ? data.upvoters : data.downvoters;
      setUsers((prev) => [...prev, ...(list?.users ?? [])]);
      setCount(list?.count ?? count);
      setHasMore(Boolean(list?.has_more));
    } catch {
      // Keep the already-loaded list on a failed page.
    } finally {
      setLoadingMore(false);
    }
  };

  // Wait for the first fetch so the panel mounts directly at its final size —
  // no oversized skeleton frame flashing before the data.
  if (!position || loading) return null;

  const title = side === "up" ? t("vote.upvoters") : t("vote.downvoters");

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label={title}
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
      style={{
        position: "fixed",
        left: position.left,
        top: position.top,
        bottom: position.bottom,
        width: position.width,
        maxHeight: position.maxHeight,
        zIndex: 80,
      }}
      className="flex flex-col overflow-hidden rounded-xl border border-border/70 bg-popover text-popover-foreground shadow-[0_18px_44px_-16px_oklch(0_0_0/0.6)]"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
        <span className="text-xs font-semibold">{title}</span>
        <span className="text-[11px] tabular-nums text-muted-foreground">{count}</span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-1">
        {error ? (
          <p className="px-2 py-3 text-xs text-muted-foreground">{t("vote.votersError")}</p>
        ) : users.length === 0 ? (
          <p className="px-2 py-3 text-xs text-muted-foreground">
            {side === "up" ? t("vote.noUpvoters") : t("vote.noDownvoters")}
          </p>
        ) : (
          <>
            {users.map((user) => (
              <VoteUserRow key={user.id} user={user} compact />
            ))}
            {hasMore && (
              <button
                type="button"
                onClick={() => void loadMore()}
                disabled={loadingMore}
                className="mt-0.5 w-full rounded-lg px-2 py-2 text-left text-xs font-medium text-primary transition-colors hover:bg-primary/5 disabled:opacity-50"
              >
                {t("vote.showMore")}
              </button>
            )}
          </>
        )}
      </div>

      <Link
        to={`/votes/${kind}/${targetId}`}
        onClick={onClose}
        className="flex items-center justify-between gap-2 border-t border-border/60 px-3 py-2 text-xs font-medium text-primary transition-colors hover:bg-primary/5"
      >
        {t("vote.allVotes")}
        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
      </Link>
    </div>,
    document.body,
  );
};
