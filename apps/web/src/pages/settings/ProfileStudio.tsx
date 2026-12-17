import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { api } from "@/integrations/api/compat";
import { toast } from "sonner";
import { ArrowLeft, Check, Loader2, Palette, QrCode, RefreshCw } from "lucide-react";
import { PentagramLoader } from "@/components/PentagramLoader";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { profileUrl } from "@/utils/entityUrl";
import { dispatchProfileCacheInvalidate } from "@/utils/profileCustomization";
import { storageUrl } from "@/utils/storage";
import {
  applyProfileThemeTokens,
  generateThemeVariants,
  isValidThemeTokens,
  type ThemeTokenMap,
  type ThemeVariant,
} from "@/utils/profileTheme";
import { ProfileStudioPreview } from "./ProfileStudioPreview";
import { ProfileQrDialog } from "@/components/profile/qr/ProfileQrDialog";
import { useQrDesign } from "@/components/profile/qr/ProfileQrButton";
import { UsernameEditor } from "./UsernameEditor";

/**
 * Profile Studio — flat, quiet, and split in two:
 *
 *   /settings/prof-studio         nickname paint (default)
 *   /settings/prof-studio/theme   profile theme
 *
 * No cards, no rounded panels, no tinted "highlights": the page reads as one
 * column of content on the app background, with hairline dividers only where
 * they clarify structure. Everything autosaves; the header whispers the state.
 */

const SAVE_DEBOUNCE_MS = 700;
const NICKNAME_PATH = "/settings/prof-studio";
const FLAIR_PATH = "/settings/prof-studio/flair";
const THEME_PATH = "/settings/prof-studio/theme";

type StudioScreen = "nickname" | "flair" | "theme";

interface LoadedProfile {
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  nickname_emoji_id: string | null;
  flair: string | null;
  public_id: number | null;
}

const EMPTY_PROFILE: LoadedProfile = {
  username: "",
  display_name: "",
  avatar_url: null,
  nickname_emoji_id: null,
  flair: null,
  public_id: null,
};

/** Order-insensitive comparison of two token maps. */
function sameTokens(a: ThemeTokenMap | null, b: ThemeTokenMap | null): boolean {
  if (!a || !b) return a === b;
  const ak = Object.keys(a);
  const bk = Object.keys(b);
  if (ak.length !== bk.length) return false;
  return ak.every((key) => a[key] === b[key]);
}

function matchVariantId(tokens: ThemeTokenMap | null, variants: ThemeVariant[]): string | null {
  if (!tokens) return null;
  return variants.find((variant) => sameTokens(tokens, variant.tokens))?.id ?? null;
}

const ProfileStudio = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const path = location.pathname.replace(/\/+$/, "");
  const screen: StudioScreen = path.endsWith("/theme")
    ? "theme"
    : path.endsWith("/flair")
      ? "flair"
      : "nickname";

  const [userId, setUserId] = useState<string | null>(null);
  const [profile, setProfile] = useState<LoadedProfile>(EMPTY_PROFILE);
  const [loading, setLoading] = useState(true);
  const [hydrated, setHydrated] = useState(false);

  const [usernameCss, setUsernameCss] = useState("");
  const [flairCss, setFlairCss] = useState("");
  const [backgroundUrl, setBackgroundUrl] = useState<string | null>(null);
  const [themeEnabled, setThemeEnabled] = useState(false);
  const [themeTokens, setThemeTokens] = useState<ThemeTokenMap | null>(null);
  const [qrCustomization, setQrCustomization] = useState<{ qr_color?: string | null; qr_emoji_id?: string | null }>({});
  const [qrOpen, setQrOpen] = useState(false);

  const [variants, setVariants] = useState<ThemeVariant[]>([]);
  const [selectedVariantId, setSelectedVariantId] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);

  const qrProfile = useMemo(
    () => ({ id: userId ?? "", public_id: profile.public_id, username: profile.username, display_name: profile.display_name }),
    [userId, profile.public_id, profile.username, profile.display_name],
  );
  const { design: qrDesign, handleDesignChange: handleQrDesignChange } = useQrDesign(qrProfile, qrCustomization, true);

  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Load ────────────────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const { data: { user } } = await api.auth.getUser();
        if (!user) {
          navigate("/auth");
          return;
        }
        setUserId(user.id);

        const profileRes = await fetch(`/api/v1/profiles?id=eq.${user.id}`);
        const profileResult = await profileRes.json();
        const row = profileResult.data?.[0] as Record<string, unknown> | undefined;
        if (cancelled) return;
        if (row) {
          setProfile({
            username: (row.username as string) || "",
            display_name: (row.display_name as string) || (row.username as string) || "",
            avatar_url: (row.avatar_url as string) || null,
            nickname_emoji_id: (row.nickname_emoji_id as string) || null,
            flair: typeof row.flair === "string" && row.flair.trim() ? row.flair : null,
            public_id: typeof row.public_id === "number" ? row.public_id : null,
          });
        }

        const { data, error } = await api
          .from("profile_customization")
          .select("*")
          .eq("user_id", user.id)
          .maybeSingle();
        if (cancelled) return;

        if (data && !error) {
          const d = data as Record<string, unknown>;
          if (typeof d.username_css === "string") setUsernameCss(d.username_css);
          if (typeof d.flair_css === "string") setFlairCss(d.flair_css);
          if (typeof d.background_url === "string") setBackgroundUrl(d.background_url);
          if (typeof d.theme_enabled === "boolean") setThemeEnabled(d.theme_enabled);
          setQrCustomization({
            qr_color: typeof d.qr_color === "string" ? d.qr_color : null,
            qr_emoji_id: typeof d.qr_emoji_id === "string" ? d.qr_emoji_id : null,
          });
          if (d.theme_tokens && isValidThemeTokens(d.theme_tokens)) {
            setThemeTokens(d.theme_tokens as ThemeTokenMap);
          }
        }
      } catch (err) {
        console.error("Failed to load studio data:", err);
        toast.error("Не удалось загрузить данные студии");
      } finally {
        if (!cancelled) {
          setLoading(false);
          setHydrated(true);
        }
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [navigate]);

  // ── Autosave ────────────────────────────────────────────────────────────
  const snapshot = JSON.stringify({ usernameCss, flairCss, themeEnabled, themeTokens });
  const baselineRef = useRef<string | null>(null);
  const dirtyRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const persist = useCallback(async () => {
    if (!userId || !dirtyRef.current) return;
    dirtyRef.current = false;
    setSaveState("saving");
    try {
      const { error } = await api.from("profile_customization").upsert({
        user_id: userId,
        username_css: usernameCss || null,
        flair_css: flairCss || null,
        theme_enabled: themeEnabled,
        theme_tokens: themeTokens ?? {},
      });
      if (error) throw error;
      dispatchProfileCacheInvalidate();
      setSaveState("saved");
      if (savedTimer.current) clearTimeout(savedTimer.current);
      savedTimer.current = setTimeout(() => setSaveState("idle"), 1800);
    } catch (err) {
      dirtyRef.current = true;
      console.error("Studio autosave failed:", err);
      setSaveState("idle");
      toast.error("Не удалось сохранить изменения");
    }
  }, [userId, usernameCss, flairCss, themeEnabled, themeTokens]);

  const persistRef = useRef(persist);
  persistRef.current = persist;

  useEffect(() => {
    if (!hydrated) return;
    // First run after hydration records the saved state — it is not an edit.
    if (baselineRef.current === null) {
      baselineRef.current = snapshot;
      return;
    }
    if (baselineRef.current === snapshot) return;
    baselineRef.current = snapshot;
    dirtyRef.current = true;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      void persistRef.current();
    }, SAVE_DEBOUNCE_MS);
  }, [snapshot, hydrated]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      if (savedTimer.current) clearTimeout(savedTimer.current);
      void persistRef.current();
    };
  }, []);

  // Live preview: only while the owner's theme is switched on.
  useEffect(() => {
    if (!themeEnabled || !themeTokens || !isValidThemeTokens(themeTokens)) return;
    return applyProfileThemeTokens(themeTokens);
  }, [themeEnabled, themeTokens]);

  // ── Theme palettes ──────────────────────────────────────────────────────
  const regeneratePalettes = useCallback(
    async (silent = false) => {
      if (!backgroundUrl) return;
      setGenerating(true);
      try {
        const url = storageUrl("post-images", backgroundUrl) || backgroundUrl;
        const res = await fetch(url);
        if (!res.ok) throw new Error(`background fetch failed: ${res.status}`);
        const list = await generateThemeVariants(await res.blob());
        if (list.length === 0) throw new Error("no variants");
        setVariants(list);
        setSelectedVariantId((current) =>
          current && list.some((variant) => variant.id === current) ? current : matchVariantId(themeTokens, list),
        );
      } catch (err) {
        console.error("Palette generation failed:", err);
        if (!silent) toast.error("Не удалось собрать палитру из фона");
      } finally {
        setGenerating(false);
      }
    },
    [backgroundUrl, themeTokens],
  );

  const autoGeneratedRef = useRef(false);
  useEffect(() => {
    if (!hydrated || !backgroundUrl || autoGeneratedRef.current) return;
    autoGeneratedRef.current = true;
    void regeneratePalettes(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated, backgroundUrl]);

  const selectVariant = (variant: ThemeVariant) => {
    setSelectedVariantId(variant.id);
    setThemeTokens(variant.tokens);
    setThemeEnabled(true);
  };

  const resetTheme = () => {
    setThemeTokens(null);
    setSelectedVariantId(null);
    setThemeEnabled(false);
  };

  const toggleTheme = (next: boolean) => {
    setThemeEnabled(next);
    if (next && !themeTokens && variants[0]) {
      setSelectedVariantId(variants[0].id);
      setThemeTokens(variants[0].tokens);
    }
  };

  // ── Navigation ──────────────────────────────────────────────────────────
  const goBack = () => {
    // A pushed entry (profile → studio, settings → studio) has a real key;
    // a direct/deep link does not, so it falls back to the owner's profile.
    if (location.key !== "default") {
      navigate(-1);
      return;
    }
    if (userId) navigate(profileUrl({ id: userId, public_id: profile.public_id }));
    else navigate("/");
  };

  const openTab = (next: StudioScreen) => {
    if (next === screen) return;
    // replace: switching tabs must not become a history step — «Назад» still
    // returns to wherever the owner came from.
    const target = next === "theme" ? THEME_PATH : next === "flair" ? FLAIR_PATH : NICKNAME_PATH;
    navigate(target, { replace: true });
  };

  if (loading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center bg-background">
        <PentagramLoader size="lg" />
      </div>
    );
  }

  if (!userId) return null;

  const effectiveVariantId = selectedVariantId ?? matchVariantId(themeTokens, variants);

  return (
    <main className="mx-auto w-full max-w-2xl px-4 pb-24 pt-2">
      <header className="flex items-center gap-1.5 py-2">
        <button
          type="button"
          onClick={goBack}
          aria-label="Назад"
          className="grid h-9 w-9 place-items-center text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <ArrowLeft className="h-[18px] w-[18px]" />
        </button>
        <h1 className="text-base font-semibold tracking-tight">Студия профиля</h1>
        <button
          type="button"
          onClick={() => setQrOpen(true)}
          title="QR-код профиля"
          aria-label="QR-код профиля"
          className="ml-auto grid h-9 w-9 place-items-center text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <QrCode className="h-[18px] w-[18px]" />
        </button>
        <span
          aria-live="polite"
          className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
        >
          {saveState === "saving" && (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Сохранение…
            </>
          )}
          {saveState === "saved" && (
            <>
              <Check className="h-3.5 w-3.5" />
              Сохранено
            </>
          )}
        </span>
      </header>

      <nav className="flex gap-7 border-b border-border/60" aria-label="Разделы студии">
        <StudioTab active={screen === "nickname"} onClick={() => openTab("nickname")}>
          Никнейм
        </StudioTab>
        <StudioTab active={screen === "flair"} onClick={() => openTab("flair")}>
          Флейр
        </StudioTab>
        <StudioTab active={screen === "theme"} onClick={() => openTab("theme")}>
          Тема
        </StudioTab>
      </nav>

      <ProfileStudioPreview
        username={profile.username}
        displayName={profile.display_name || profile.username}
        seedKey={userId}
        avatarUrl={profile.avatar_url}
        backgroundUrl={backgroundUrl}
        usernameCss={usernameCss}
        nicknameEmojiId={profile.nickname_emoji_id}
        flair={profile.flair}
        flairCss={flairCss}
      />

      {screen === "nickname" ? (
        <section className="pt-6">
          <UsernameEditor value={usernameCss} onChange={setUsernameCss} />
        </section>
      ) : screen === "flair" ? (
        <section className="pt-6">
          <UsernameEditor
            value={flairCss}
            onChange={setFlairCss}
            title="Цвет флейра"
            themeHint="Флейр наследует цвет текста темы — по умолчанию белый, как био."
          />
        </section>
      ) : (
        <section className="pt-5">
          <div className="flex items-center justify-between gap-4 border-b border-border/60 py-3">
            <div className="min-w-0">
              <p className="text-sm font-medium">Показывать тему</p>
              <p className="mt-0.5 text-xs leading-snug text-muted-foreground">
                Перекрашивает фон, карточки и кнопки профиля
              </p>
            </div>
            <Switch
              checked={themeEnabled}
              onCheckedChange={toggleTheme}
              aria-label="Показывать тему зрителям"
            />
          </div>

          <div className="py-4">
            {backgroundUrl ? (
              <>
                <div className="mb-3 flex items-center justify-between gap-2">
                  <p className="text-sm font-medium">Палитра из фона</p>
                  <button
                    type="button"
                    onClick={() => void regeneratePalettes()}
                    disabled={generating}
                    className="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
                  >
                    <RefreshCw className={cn("h-3.5 w-3.5", generating && "animate-spin")} />
                    Обновить
                  </button>
                </div>

                {variants.length > 0 ? (
                  <div className="grid grid-cols-5 gap-1.5">
                    {variants.map((variant) => (
                      <ThemeSwatch
                        key={variant.id}
                        variant={variant}
                        selected={variant.id === effectiveVariantId}
                        onClick={() => selectVariant(variant)}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {generating ? "Собираем палитру…" : "Палитра не собрана — нажмите «Обновить»."}
                  </p>
                )}
              </>
            ) : (
              <div className="flex items-start gap-2.5 text-xs leading-relaxed text-muted-foreground">
                <Palette className="mt-0.5 h-4 w-4 shrink-0" />
                <p>
                  Добавьте фон профиля — палитра соберётся из него автоматически.
                  Фон меняется в профиле, в режиме редактирования.
                </p>
              </div>
            )}
          </div>

          {(themeTokens || themeEnabled) && (
            <button
              type="button"
              onClick={resetTheme}
              className="text-xs text-muted-foreground transition-colors hover:text-destructive"
            >
              Сбросить тему
            </button>
          )}
        </section>
      )}

      <ProfileQrDialog
        open={qrOpen}
        onClose={() => setQrOpen(false)}
        profile={qrProfile}
        design={qrDesign}
        canEdit
        onDesignChange={handleQrDesignChange}
      />
    </main>
  );
};

function StudioTab({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cn(
        "-mb-px border-b-2 pb-2.5 pt-1 text-sm transition-colors",
        active
          ? "border-primary font-medium text-foreground"
          : "border-transparent text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function ThemeSwatch({
  variant,
  selected,
  onClick,
}: {
  variant: ThemeVariant;
  selected: boolean;
  onClick: () => void;
}) {
  const { h, s, l } = variant.color;
  const from = `hsl(${h} ${Math.min(100, s + 8)}% ${Math.max(18, l - 14)}%)`;
  const to = `hsl(${h} ${Math.min(100, s)}% ${Math.min(84, l + 20)}%)`;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      aria-label={variant.name}
      className="flex flex-col items-center gap-1.5 py-1"
    >
      <span
        className={cn(
          "relative grid h-10 w-10 place-items-center rounded-full ring-1 ring-inset ring-black/15 transition-shadow",
          selected && "ring-2 ring-primary ring-offset-2 ring-offset-background",
        )}
        style={{ background: `linear-gradient(135deg, ${from}, ${to})` }}
      >
        {selected && <Check className="h-4 w-4 text-white drop-shadow" />}
      </span>
      <span
        className={cn(
          "text-[11px] leading-none",
          selected ? "font-medium text-foreground" : "text-muted-foreground",
        )}
      >
        {variant.name}
      </span>
    </button>
  );
}

export default ProfileStudio;
