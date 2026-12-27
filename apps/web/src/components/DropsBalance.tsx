import { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import { api } from "@/integrations/api/compat";
import { CurrencyIcon } from "@/components/CurrencyIcon";
import { useAuth } from "@/hooks/useAuth";
import { PROFILE_CACHE_INVALIDATE_EVENT, profileCacheInvalidateUserId } from "@/utils/profileCacheEvents";

interface DropsBalanceProps {
  className?: string;
}

export function DropsBalance({ className = "" }: DropsBalanceProps) {
  const { user } = useAuth();
  const [drops, setDrops] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    const fetchBalance = async () => {
      try {
        const session = await api.auth.getSession();
        const token = session.data.session?.access_token;
        if (!token) return;

        const res = await fetch("/api/v1/user/drops", {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await res.json();
        if (active && data.success) {
          setDrops(data.data.drops ?? 0);
        }
      } catch {
        // silent
      }
    };

    void fetchBalance();
    const interval = setInterval(() => void fetchBalance(), 30000);
    const onInvalidate = (event: Event) => {
      const changed = profileCacheInvalidateUserId(event);
      if (changed && user?.id && changed !== user.id) return;
      void fetchBalance();
    };
    window.addEventListener(PROFILE_CACHE_INVALIDATE_EVENT, onInvalidate);
    return () => {
      active = false;
      clearInterval(interval);
      window.removeEventListener(PROFILE_CACHE_INVALIDATE_EVENT, onInvalidate);
    };
  }, [user?.id]);

  if (drops === null) return null;

  return (
    <Link
      to="/wallet"
      className={`flex items-center gap-1.5 hover:opacity-80 transition-opacity ${className}`}
    >
      <CurrencyIcon kind="drops" className="w-4 h-4" />
      <span className="text-sm font-medium">{drops}</span>
    </Link>
  );
}
