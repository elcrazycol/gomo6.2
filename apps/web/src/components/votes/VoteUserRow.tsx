import { Link } from "react-router-dom";

import { UserAvatar } from "@/components/UserAvatar";
import { profileUrl } from "@/utils/entityUrl";
import type { VoteUser } from "@/services/votesApi";
import { cn } from "@/lib/utils";

export const VoteUserRow = ({
  user,
  compact = false,
}: {
  user: VoteUser;
  compact?: boolean;
}) => (
  <Link
    to={profileUrl({ id: user.id, public_id: user.public_id })}
    onClick={(event) => event.stopPropagation()}
    className={cn(
      "flex items-center gap-2 rounded-lg transition-colors hover:bg-foreground/[0.05]",
      compact ? "px-2 py-1.5" : "px-2.5 py-2",
    )}
  >
    <UserAvatar
      src={user.avatar_url ?? null}
      userId={user.id}
      alt={user.display_name || user.username}
      className={compact ? "h-7 w-7 shrink-0" : "h-8 w-8 shrink-0"}
    />
    <span className={cn("min-w-0 flex-1 truncate font-medium", compact ? "text-[13px]" : "text-sm")}>
      {user.display_name || user.username}
    </span>
    {user.display_name && (
      <span className="max-w-[45%] shrink-0 truncate text-[11px] text-muted-foreground">
        @{user.username}
      </span>
    )}
  </Link>
);
