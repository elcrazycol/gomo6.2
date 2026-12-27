import { useEffect, useState, useCallback, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "@/integrations/api/compat";
import type { User } from "@/integrations/api/client";
import { getCurrentUserMeta } from "@/utils/currentUserMeta";
import { toast } from "sonner";

/**
 * Shared moderator gate for admin pages (/moderation/*).
 *
 * Every admin page used to run the same uncached 4-request sequence on mount:
 *   getUser → user_roles → profiles → user_achievements
 * Navigation between admin pages fired all 4 again. This hook collapses the
 * last 3 into getCurrentUserMeta(), which batches them into a single call and
 * caches the result for 5 minutes (invalidated on profile-cache:invalidate).
 *
 * Pass `true` for the ticket-staff gate (`/moderation/tickets`): access is
 * then decided by ticket roles (moderator/curator/developer/admin) rather than
 * the helper-inclusive moderation read gate.
 *
 * Returns the auth user plus cached meta; redirects unauthenticated users to
 * /auth and non-staff to "/" with a toast.
 */
export function useModeratorGate(allowTicketStaff = false) {
  const navigate = useNavigate();
  // Keep the full user object (mobile menu / headers expect the complete
  // OpenAPI User shape); only `.id` is actually consumed by the gate.
  const [user, setUser] = useState<User | null>(null);
  const [isModerator, setIsModerator] = useState(false);
  // Helpers may only READ the moderation surface: the pages render for them but
  // every action control is hidden.
  const [canReadModeration, setCanReadModeration] = useState(false);
  // Admin: may grant/revoke staff roles from the UI.
  const [isAdmin, setIsAdmin] = useState(false);
  const [isDeveloper, setIsDeveloper] = useState(false);
  const [isCurator, setIsCurator] = useState(false);
  const [canAccessBugTickets, setCanAccessBugTickets] = useState(false);
  const [canAccessAdminTickets, setCanAccessAdminTickets] = useState(false);
  const [canReopenTickets, setCanReopenTickets] = useState(false);
  const [currentUserUsername, setCurrentUserUsername] = useState("");
  const [currentUserColor, setCurrentUserColor] = useState("");
  // True while mounted. Guards against React StrictMode double-fire (dev) and
  // late async resolution after unmount — only the first check applies state
  // and navigation.
  const mountedRef = useRef(true);

  const checkAuth = useCallback(async () => {
    const { data: { user } } = await api.auth.getUser();

    if (!mountedRef.current) return;

    if (!user) {
      navigate("/auth");
      return;
    }

    setUser(user);

    const meta = await getCurrentUserMeta(user.id);
    if (!mountedRef.current) return;
    const roles = meta.roles ?? [];

    const isMod = roles.some((r) => r === "moderator" || r === "admin");
    const admin = roles.includes("admin");
    const developer = roles.includes("developer");
    const curator = roles.includes("curator");
    const helper = roles.includes("helper");
    const canReadBase = isMod || helper;
    const bugTickets = developer || admin;
    const adminTickets = isMod || curator || developer || admin;
    const canRead = allowTicketStaff ? bugTickets || adminTickets : canReadBase;

    if (!canRead) {
      toast.error("У вас нет доступа к этой странице");
      navigate("/");
      return;
    }

    setIsModerator(isMod);
    setIsAdmin(admin);
    setIsDeveloper(developer);
    setIsCurator(curator);
    setCanAccessBugTickets(bugTickets);
    setCanAccessAdminTickets(adminTickets);
    setCanReopenTickets(developer || admin);
    setCanReadModeration(canRead);
    setCurrentUserUsername(meta.username);
    setCurrentUserColor(meta.color);
  }, [navigate, allowTicketStaff]);

  useEffect(() => {
    mountedRef.current = true;
    checkAuth();
    return () => {
      mountedRef.current = false;
    };
  }, [checkAuth]);

  return {
    user,
    isModerator,
    isAdmin,
    isDeveloper,
    isCurator,
    canReadModeration,
    canAccessBugTickets,
    canAccessAdminTickets,
    canViewTickets: canAccessBugTickets || canAccessAdminTickets,
    canReopenTickets,
    currentUserUsername,
    currentUserColor,
  };
}
