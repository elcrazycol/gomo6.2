import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ChevronDown, Shield, UserRound, Search, MessageSquare, Activity, BarChart3 } from "lucide-react";
import { apiClient } from "@/integrations/api/client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PentagramLoader } from "@/components/PentagramLoader";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

type Audience = "everyone" | "friends" | "nobody";
type Preset = "public" | "private" | "anonymous" | "custom";

interface PrivacyConfig {
  preset: Preset;
  anonymous_mode: boolean;
  profile_visibility: Audience;
  avatar_visibility: Audience;
  banner_visibility: Audience;
  bio_visibility: Audience;
  counters_visibility: Audience;
  join_date_visibility: Audience;
  public_id_visibility: Audience;
  badges_visibility: Audience;
  theme_visibility: Audience;
  online_visibility: Audience;
  last_seen_visibility: Audience;
  threads_visibility: Audience;
  replies_visibility: Audience;
  wall_visibility: Audience;
  likes_given_visibility: Audience;
  likes_received_visibility: Audience;
  reactions_visibility: Audience;
  albums_visibility: Audience;
  stories_visibility: Audience;
  gifts_visibility: Audience;
  achievements_visibility: Audience;
  stats_visibility: Audience;
  avatar_history_visibility: Audience;
  friends_visibility: Audience;
  subscribers_visibility: Audience;
  subscriptions_visibility: Audience;
  communities_visibility: Audience;
  roles_visibility: Audience;
  search_users: boolean;
  search_content: boolean;
  search_by_username: boolean;
  search_by_public_id: boolean;
  search_engines: boolean;
  wall_posts_policy: Audience;
  dm_policy: Audience;
  mentions_policy: Audience;
  follows_policy: Audience;
  invites_policy: Audience;
  replies_policy: Audience;
  show_detailed_stats: boolean;
  stats_metrics: Record<string, boolean>;
  strip_metadata: boolean;
}

interface PrivacyResponse {
  preset: Preset;
  anonymous_mode: boolean;
  settings: PrivacyConfig;
}

const COPY = {
  ru: {
    title: "Приватность",
    subtitle: "Что видно другим, кто может писать и где вы появляетесь.",
    back: "Настройки",
    presets: "Пресеты",
    presetsHint: "Быстрый старт. Дальше можно настроить всё вручную — пресет станет «Свой».",
    public: "Публичный",
    publicDesc: "Всё видно всем.",
    private: "Приватный профиль",
    privateDesc: "Профиль и контент — только друзьям.",
    anonymous: "Анонимный режим",
    anonymousDesc: "Профиль исчезает, контент — от «anon».",
    active: "Активен",
    apply: "Применить пресет",
    applyTitle: "Применить пресет?",
    applyDesc: "Текущие настройки будут заменены. Это действие можно отменить, выбрав другой пресет.",
    cancel: "Отмена",
    applyConfirm: "Применить",
    save: "Сохранить",
    saving: "Сохраняем…",
    saved: "Сохранено",
    unsaved: "Несохранённые изменения",
    reset: "Сбросить",
    everyone: "Все",
    friends: "Друзья",
    nobody: "Никто",
    on: "Вкл",
    off: "Выкл",
    profile: "Профиль",
    content: "Контент",
    people: "Люди",
    search: "Поиск",
    interactions: "Взаимодействия",
    presence: "Присутствие",
    media: "Медиа",
    stats: "Статистика",
    warning: "Профиль скрыт, но записи видны. Если это не задумано — скройте «Записи».",
    anonymousWarning: "Анонимный режим скрывает личность, но контент остаётся видимым от «anon».",
    profile_visibility: "Страница профиля",
    profile_visibility_hint: "Кто может открыть профиль целиком.",
    avatar_visibility: "Аватар",
    avatar_visibility_hint: "Кто видит аватар в профиле, лентах и списках.",
    banner_visibility: "Баннер",
    banner_visibility_hint: "Фоновая картинка профиля.",
    bio_visibility: "О себе",
    bio_visibility_hint: "Био и оформленное описание.",
    counters_visibility: "Счётчики",
    counters_visibility_hint: "Посты, треды, лайки, просмотры, гамма.",
    join_date_visibility: "Дата регистрации",
    join_date_visibility_hint: "Когда создан аккаунт.",
    public_id_visibility: "Публичный номер",
    public_id_visibility_hint: "Короткий номер в ссылках /profile/<n>.",
    badges_visibility: "Бейджи и ник-стиль",
    badges_visibility_hint: "CSS ника, бейдж, никнейм-эмодзи.",
    theme_visibility: "Тема профиля",
    theme_visibility_hint: "Цвета и оформление профиля.",
    online_visibility: "Статус «в сети»",
    online_visibility_hint: "Кто видит, что вы онлайн.",
    last_seen_visibility: "Время последнего визита",
    last_seen_visibility_hint: "Точное «был(а) …».",
    threads_visibility: "Записи",
    threads_visibility_hint: "Треды, созданные вами.",
    replies_visibility: "Ответы и комментарии",
    replies_visibility_hint: "Ваши ответы в тредах и комментарии.",
    wall_visibility: "Стена",
    wall_visibility_hint: "Посты на вашей стене.",
    likes_given_visibility: "Поставленные лайки",
    likes_given_visibility_hint: "Кто видит, что вы лайкаете.",
    likes_received_visibility: "Полученные лайки",
    likes_received_visibility_hint: "Счётчик и список лайков на ваших постах.",
    reactions_visibility: "Реакции",
    reactions_visibility_hint: "Кто видит ваши реакции.",
    albums_visibility: "Альбомы",
    albums_visibility_hint: "Фотоальбомы профиля.",
    stories_visibility: "Сторис",
    stories_visibility_hint: "Кто видит ваши сторис.",
    gifts_visibility: "Подарки",
    gifts_visibility_hint: "Подарки и их отправители.",
    achievements_visibility: "Достижения",
    achievements_visibility_hint: "Ачивки и награды.",
    stats_visibility: "Статистика",
    stats_visibility_hint: "Раздел статистики в профиле.",
    avatar_history_visibility: "История аватаров",
    avatar_history_visibility_hint: "Прошлые аватары и даты.",
    friends_visibility: "Друзья",
    friends_visibility_hint: "Список друзей.",
    subscribers_visibility: "Подписчики",
    subscribers_visibility_hint: "Кто на вас подписан.",
    subscriptions_visibility: "Подписки",
    subscriptions_visibility_hint: "На кого подписаны вы.",
    communities_visibility: "Сообщества",
    communities_visibility_hint: "Членство в GomoSub.",
    roles_visibility: "Роли",
    roles_visibility_hint: "Роли в сообществах.",
    search_users: "В поиске пользователей",
    search_users_hint: "Находить вас по нику в поиске людей.",
    search_content: "В поиске контента",
    search_content_hint: "Ваши записи в результатах поиска.",
    search_by_username: "Поиск по нику",
    search_by_username_hint: "Можно ли найти вас, введя ник.",
    search_by_public_id: "Поиск по номеру",
    search_by_public_id_hint: "Можно ли открыть профиль по /profile/<n>.",
    search_engines: "Индексация поисковиками",
    search_engines_hint: "Разрешить Google/Яндексу показывать профиль.",
    wall_posts_policy: "Кто может писать на стене",
    dm_policy: "Кто может писать в личку",
    mentions_policy: "Кто может упоминать",
    follows_policy: "Кто может подписываться",
    invites_policy: "Кто может приглашать в сообщества",
    replies_policy: "Кто может отвечать на записи",
    show_detailed_stats: "Подробная статистика",
    show_detailed_stats_hint: "Графики и разбивка по метрикам.",
    strip_metadata: "Удалять метаданные",
    strip_metadata_hint: "EXIF/GPS из фото и видео.",
    stats_metrics: "Метрики",
    stat_garma: "Гамма",
    stat_posts: "Записи",
    stat_threads: "Треды",
    stat_postLikes: "Лайки постов",
    stat_threadLikes: "Лайки тредов",
    stat_replies: "Ответы",
    stat_time: "Время на сайте",
    unknownPreset: "Не удалось применить пресет",
    saveError: "Не удалось сохранить",
  },
  en: {
    title: "Privacy",
    subtitle: "What others see, who can contact you, and where you appear.",
    back: "Settings",
    presets: "Presets",
    presetsHint: "A quick start. Fine-tune below — the preset becomes Custom.",
    public: "Public",
    publicDesc: "Everything is visible.",
    private: "Private profile",
    privateDesc: "Profile and content for friends only.",
    anonymous: "Anonymous mode",
    anonymousDesc: "Profile disappears; content is from anon.",
    active: "Active",
    apply: "Apply preset",
    applyTitle: "Apply this preset?",
    applyDesc: "Current settings will be replaced. You can switch to another preset later.",
    cancel: "Cancel",
    applyConfirm: "Apply",
    save: "Save",
    saving: "Saving…",
    saved: "Saved",
    unsaved: "Unsaved changes",
    reset: "Reset",
    everyone: "Everyone",
    friends: "Friends",
    nobody: "Nobody",
    on: "On",
    off: "Off",
    profile: "Profile",
    content: "Content",
    people: "People",
    search: "Search",
    interactions: "Interactions",
    presence: "Presence",
    media: "Media",
    stats: "Statistics",
    warning: "The profile is hidden but posts are visible. Hide Posts too if that is not intended.",
    anonymousWarning: "Anonymous mode hides identity, but content remains visible as anon.",
    profile_visibility: "Profile page",
    profile_visibility_hint: "Who can open the full profile.",
    avatar_visibility: "Avatar",
    avatar_visibility_hint: "Who sees the avatar in profiles, feeds and lists.",
    banner_visibility: "Banner",
    banner_visibility_hint: "Profile background image.",
    bio_visibility: "Bio",
    bio_visibility_hint: "Bio and rich description.",
    counters_visibility: "Counters",
    counters_visibility_hint: "Posts, threads, likes, views, garma.",
    join_date_visibility: "Join date",
    join_date_visibility_hint: "When the account was created.",
    public_id_visibility: "Public number",
    public_id_visibility_hint: "Short /profile/<n> number.",
    badges_visibility: "Badges and name style",
    badges_visibility_hint: "Name CSS, badge, nickname emoji.",
    theme_visibility: "Profile theme",
    theme_visibility_hint: "Profile colours and appearance.",
    online_visibility: "Online status",
    online_visibility_hint: "Who sees that you are online.",
    last_seen_visibility: "Last seen",
    last_seen_visibility_hint: "Exact “last seen” time.",
    threads_visibility: "Posts",
    threads_visibility_hint: "Threads you create.",
    replies_visibility: "Replies and comments",
    replies_visibility_hint: "Your replies and comments.",
    wall_visibility: "Wall",
    wall_visibility_hint: "Posts on your wall.",
    likes_given_visibility: "Likes given",
    likes_given_visibility_hint: "Who sees what you like.",
    likes_received_visibility: "Likes received",
    likes_received_visibility_hint: "Count and list of likes on your posts.",
    reactions_visibility: "Reactions",
    reactions_visibility_hint: "Who sees your reactions.",
    albums_visibility: "Albums",
    albums_visibility_hint: "Profile photo albums.",
    stories_visibility: "Stories",
    stories_visibility_hint: "Who sees your stories.",
    gifts_visibility: "Gifts",
    gifts_visibility_hint: "Gifts and their senders.",
    achievements_visibility: "Achievements",
    achievements_visibility_hint: "Achievements and awards.",
    stats_visibility: "Statistics",
    stats_visibility_hint: "The stats section in the profile.",
    avatar_history_visibility: "Avatar history",
    avatar_history_visibility_hint: "Past avatars and dates.",
    friends_visibility: "Friends",
    friends_visibility_hint: "Friends list.",
    subscribers_visibility: "Subscribers",
    subscribers_visibility_hint: "Who follows you.",
    subscriptions_visibility: "Subscriptions",
    subscriptions_visibility_hint: "Who you follow.",
    communities_visibility: "Communities",
    communities_visibility_hint: "GomoSub membership.",
    roles_visibility: "Roles",
    roles_visibility_hint: "Community roles.",
    search_users: "In user search",
    search_users_hint: "Find you by name in people search.",
    search_content: "In content search",
    search_content_hint: "Your posts in search results.",
    search_by_username: "Search by username",
    search_by_username_hint: "Can people find you by typing your username.",
    search_by_public_id: "Search by number",
    search_by_public_id_hint: "Can people open /profile/<n>.",
    search_engines: "Search engine indexing",
    search_engines_hint: "Allow Google/Bing to show the profile.",
    wall_posts_policy: "Who can post on the wall",
    dm_policy: "Who can send DMs",
    mentions_policy: "Who can mention you",
    follows_policy: "Who can follow you",
    invites_policy: "Who can invite you to communities",
    replies_policy: "Who can reply to your posts",
    show_detailed_stats: "Detailed statistics",
    show_detailed_stats_hint: "Charts and per-metric breakdown.",
    strip_metadata: "Strip metadata",
    strip_metadata_hint: "EXIF/GPS from photos and videos.",
    stats_metrics: "Metrics",
    stat_garma: "Garma",
    stat_posts: "Posts",
    stat_threads: "Threads",
    stat_postLikes: "Post likes",
    stat_threadLikes: "Thread likes",
    stat_replies: "Replies",
    stat_time: "Time on site",
    unknownPreset: "Could not apply the preset",
    saveError: "Could not save",
  },
} as const;

type Copy = Record<string, string>;

const unwrapPrivacy = (data: PrivacyResponse | PrivacyResponse[] | null | undefined): PrivacyResponse | null =>
  Array.isArray(data) ? (data[0] ?? null) : (data ?? null);

const STAT_KEYS = ["garma", "posts", "threads", "postLikes", "threadLikes", "replies", "time"] as const;

const PRESETS: { id: Exclude<Preset, "custom">; title: string; desc: string }[] = [
  { id: "public", title: "public", desc: "publicDesc" },
  { id: "private", title: "private", desc: "privateDesc" },
  { id: "anonymous", title: "anonymous", desc: "anonymousDesc" },
];

const SquareSwitch = ({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    onClick={() => onChange(!checked)}
    className={cn(
      "relative inline-flex h-5 w-9 shrink-0 items-center border transition-colors",
      checked ? "border-foreground bg-foreground" : "border-border bg-transparent",
    )}
  >
    <span
      className={cn(
        "absolute top-0.5 h-3.5 w-3.5 transition-transform",
        checked ? "translate-x-[18px] bg-background" : "translate-x-0.5 bg-muted-foreground",
      )}
    />
  </button>
);

const Segmented = ({
  value,
  onChange,
  copy,
  label,
}: {
  value: Audience;
  onChange: (v: Audience) => void;
  copy: Copy;
  label: string;
}) => (
  <div className="inline-flex shrink-0 border border-border" role="group" aria-label={label}>
    {(["everyone", "friends", "nobody"] as const).map((option) => (
      <button
        key={option}
        type="button"
        onClick={() => onChange(option)}
        aria-pressed={value === option}
        className={cn(
          "px-2 py-1 text-[11px] leading-none transition-colors",
          value === option ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground",
        )}
      >
        {copy[option]}
      </button>
    ))}
  </div>
);

const Row = ({
  title,
  hint,
  children,
  disabled,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
  disabled?: boolean;
}) => (
  <div className={cn("flex items-center justify-between gap-4 border-b border-border/60 py-2.5 last:border-b-0", disabled && "opacity-55")}>
    <div className="min-w-0">
      <div className="text-[13px] leading-tight">{title}</div>
      {hint && <div className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{hint}</div>}
    </div>
    {children}
  </div>
);

const AudienceRow = ({
  copy,
  config,
  field,
  onAudience,
  disabled,
}: {
  copy: Copy;
  config: PrivacyConfig;
  field: keyof PrivacyConfig;
  onAudience: (field: keyof PrivacyConfig, value: Audience) => void;
  disabled?: boolean;
}) => (
  <Row title={copy[field as keyof Copy] as string} hint={copy[`${field}_hint` as keyof Copy] as string | undefined} disabled={disabled}>
    <Segmented
      value={config[field] as Audience}
      onChange={(v) => onAudience(field, v)}
      copy={copy}
      label={copy[field as keyof Copy] as string}
    />
  </Row>
);

const BoolRow = ({
  label,
  hint,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) => (
  <Row title={label} hint={hint} disabled={disabled}>
    <SquareSwitch checked={checked} onChange={onChange} label={label} />
  </Row>
);

const Category = ({
  icon: Icon,
  title,
  hint,
  open,
  onToggle,
  children,
  count,
}: {
  icon: typeof Shield;
  title: string;
  hint?: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
  count: number;
}) => (
  <section className="border border-border bg-background">
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left hover:bg-muted/40"
    >
      <span className="flex items-center gap-2">
        <Icon className="h-4 w-4 text-muted-foreground" strokeWidth={1.6} />
        <span className="text-[13px] font-medium">{title}</span>
        {count > 0 && (
          <span className="border border-border px-1 text-[10px] leading-4 text-muted-foreground">{count}</span>
        )}
      </span>
      <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition-transform", open && "rotate-180")} />
    </button>
    {open && (
      <div className="border-t border-border px-3">
        {hint && <p className="py-2 text-[11px] leading-snug text-muted-foreground">{hint}</p>}
        {children}
      </div>
    )}
  </section>
);

export default function PrivacySettings() {
  const { i18n } = useTranslation();
  const copy: Copy = i18n.language?.startsWith("ru") ? COPY.ru : COPY.en;

  const [saved, setSaved] = useState<PrivacyConfig | null>(null);
  const [draft, setDraft] = useState<PrivacyConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [pendingPreset, setPendingPreset] = useState<Exclude<Preset, "custom"> | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const resp = await apiClient.request<PrivacyResponse>("/api/v1/privacy/settings");
      const payload = unwrapPrivacy(resp.data as PrivacyResponse | PrivacyResponse[] | null);
      if (!payload) throw new Error("empty response");
      setSaved(payload.settings);
      setDraft(payload.settings);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load privacy settings");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const dirty = useMemo(() => {
    if (!saved || !draft) return false;
    return JSON.stringify(saved) !== JSON.stringify(draft);
  }, [saved, draft]);

  const setAudience = (field: keyof PrivacyConfig, value: Audience) => {
    setDraft((prev) => (prev ? { ...prev, [field]: value } : prev));
  };

  const setBool = (field: keyof PrivacyConfig, value: boolean) => {
    setDraft((prev) => (prev ? { ...prev, [field]: value } : prev));
  };

  const setMetric = (key: string, value: boolean) => {
    setDraft((prev) =>
      prev ? { ...prev, stats_metrics: { ...prev.stats_metrics, [key]: value } } : prev,
    );
  };

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const resp = await apiClient.request<PrivacyResponse>("/api/v1/privacy/settings", {
        method: "PUT",
        body: JSON.stringify({ preset: "custom", settings: draft }),
      });
      const payload = unwrapPrivacy(resp.data as PrivacyResponse | PrivacyResponse[] | null);
      if (!payload) throw new Error("empty response");
      setSaved(payload.settings);
      setDraft(payload.settings);
      toast.success(copy.saved);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : copy.saveError);
    } finally {
      setSaving(false);
    }
  };

  const applyPreset = async (preset: Exclude<Preset, "custom">) => {
    setPendingPreset(null);
    setSaving(true);
    try {
      const resp = await apiClient.request<PrivacyResponse>("/api/v1/privacy/settings", {
        method: "PUT",
        body: JSON.stringify({ preset }),
      });
      const payload = unwrapPrivacy(resp.data as PrivacyResponse | PrivacyResponse[] | null);
      if (!payload) throw new Error("empty response");
      setSaved(payload.settings);
      setDraft(payload.settings);
      toast.success(copy.saved);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : copy.unknownPreset);
    } finally {
      setSaving(false);
    }
  };

  const reset = () => {
    if (saved) setDraft(saved);
  };

  if (loading || !draft) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <PentagramLoader size="lg" />
      </div>
    );
  }

  const activePreset = !dirty ? saved?.preset ?? "custom" : "custom";
  const showWarning =
    draft.profile_visibility !== "everyone" &&
    draft.threads_visibility === "everyone" &&
    draft.replies_visibility === "everyone";

  const changedIn = (keys: (keyof PrivacyConfig)[]) => {
    if (!saved) return 0;
    return keys.reduce((n, key) => (JSON.stringify(saved[key]) !== JSON.stringify(draft[key]) ? n + 1 : n), 0);
  };

  const audienceSection = (keys: (keyof PrivacyConfig)[]) =>
    keys.map((key) => (
      <AudienceRow key={key} copy={copy} config={draft} field={key} onAudience={setAudience} />
    ));

  return (
    <main className="mx-auto w-full max-w-3xl px-3 pb-24 pt-4 sm:px-4">
      <div className="mb-4 flex items-center gap-2">
        <Link
          to="/settings"
          className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          {copy.back}
        </Link>
      </div>

      <header className="mb-4 border-b border-border pb-3">
        <h1 className="text-lg font-semibold tracking-tight">{copy.title}</h1>
        <p className="mt-1 text-xs text-muted-foreground">{copy.subtitle}</p>
      </header>

      <section className="mb-4">
        <div className="mb-2 flex items-baseline justify-between gap-3">
          <h2 className="text-[11px] font-medium uppercase tracking-[0.14em] text-muted-foreground">{copy.presets}</h2>
        </div>
        <div className="grid grid-cols-1 border border-border sm:grid-cols-3">
          {PRESETS.map((preset, index) => {
            const active = activePreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => setPendingPreset(preset.id)}
                className={cn(
                  "flex flex-col items-start gap-1 px-3 py-3 text-left transition-colors",
                  index > 0 && "border-t border-border sm:border-l sm:border-t-0",
                  active ? "bg-muted/60" : "hover:bg-muted/30",
                )}
              >
                <span className="flex w-full items-center justify-between gap-2 text-[13px] font-medium">
                  {copy[preset.title as keyof Copy] as string}
                  {active && (
                    <span className="border border-border px-1 text-[10px] leading-4 text-muted-foreground">{copy.active}</span>
                  )}
                </span>
                <span className="text-[11px] leading-snug text-muted-foreground">
                  {copy[preset.desc as keyof Copy] as string}
                </span>
              </button>
            );
          })}
        </div>
        <p className="mt-1.5 text-[11px] text-muted-foreground">{copy.presetsHint}</p>
      </section>

      {(showWarning || draft.anonymous_mode) && (
        <div className="mb-4 border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-[11px] leading-snug text-amber-700 dark:text-amber-300">
          {showWarning ? copy.warning : copy.anonymousWarning}
        </div>
      )}

      <div className="space-y-2">
        <Category
          icon={UserRound}
          title={copy.profile}
          open={!!open.profile}
          onToggle={() => setOpen((s) => ({ ...s, profile: !s.profile }))}
          count={changedIn([
            "profile_visibility", "avatar_visibility", "banner_visibility", "bio_visibility",
            "counters_visibility", "join_date_visibility", "public_id_visibility",
            "badges_visibility", "theme_visibility",
          ])}
        >
          {audienceSection([
            "profile_visibility", "avatar_visibility", "banner_visibility", "bio_visibility",
            "counters_visibility", "join_date_visibility", "public_id_visibility",
            "badges_visibility", "theme_visibility",
          ])}
        </Category>

        <Category
          icon={Shield}
          title={copy.content}
          open={!!open.content}
          onToggle={() => setOpen((s) => ({ ...s, content: !s.content }))}
          count={changedIn([
            "threads_visibility", "replies_visibility", "wall_visibility",
            "gifts_visibility", "achievements_visibility", "stats_visibility",
          ])}
        >
          {audienceSection([
            "threads_visibility", "replies_visibility", "wall_visibility",
            "gifts_visibility", "achievements_visibility", "stats_visibility",
          ])}
        </Category>

        <Category
          icon={Search}
          title={copy.search}
          open={!!open.search}
          onToggle={() => setOpen((s) => ({ ...s, search: !s.search }))}
          count={changedIn(["search_users", "search_content", "search_by_username", "search_by_public_id", "search_engines"])}
        >
          <BoolRow label={copy.search_users} hint={copy.search_users_hint} checked={draft.search_users} onChange={(v) => setBool("search_users", v)} />
          <BoolRow label={copy.search_content} hint={copy.search_content_hint} checked={draft.search_content} onChange={(v) => setBool("search_content", v)} />
          <BoolRow label={copy.search_by_username} hint={copy.search_by_username_hint} checked={draft.search_by_username} onChange={(v) => setBool("search_by_username", v)} />
          <BoolRow label={copy.search_by_public_id} hint={copy.search_by_public_id_hint} checked={draft.search_by_public_id} onChange={(v) => setBool("search_by_public_id", v)} />
          <BoolRow label={copy.search_engines} hint={copy.search_engines_hint} checked={draft.search_engines} onChange={(v) => setBool("search_engines", v)} />
        </Category>

        <Category
          icon={MessageSquare}
          title={copy.interactions}
          open={!!open.interactions}
          onToggle={() => setOpen((s) => ({ ...s, interactions: !s.interactions }))}
          count={changedIn(["dm_policy", "wall_posts_policy"])}
        >
          {audienceSection(["dm_policy", "wall_posts_policy"])}
        </Category>

        <Category
          icon={Activity}
          title={copy.presence}
          open={!!open.presence}
          onToggle={() => setOpen((s) => ({ ...s, presence: !s.presence }))}
          count={changedIn(["online_visibility", "last_seen_visibility"])}
        >
          {audienceSection(["online_visibility", "last_seen_visibility"])}
        </Category>

        <Category
          icon={BarChart3}
          title={copy.stats}
          open={!!open.stats}
          onToggle={() => setOpen((s) => ({ ...s, stats: !s.stats }))}
          count={changedIn(["show_detailed_stats", "stats_metrics"])}
        >
          <BoolRow label={copy.show_detailed_stats} hint={copy.show_detailed_stats_hint} checked={draft.show_detailed_stats} onChange={(v) => setBool("show_detailed_stats", v)} />
          <div className="border-b border-border/60 py-2.5">
            <div className="mb-1.5 text-[11px] uppercase tracking-[0.12em] text-muted-foreground">{copy.stats_metrics}</div>
            <div className="divide-y divide-border/60 border border-border/60">
              {STAT_KEYS.map((key) => (
                <BoolRow
                  key={key}
                  label={copy[`stat_${key}` as keyof Copy] as string}
                  checked={draft.stats_metrics[key] === true}
                  onChange={(v) => setMetric(key, v)}
                  disabled={!draft.show_detailed_stats}
                />
              ))}
            </div>
          </div>
        </Category>
      </div>

      {/* Sits above the mobile bottom rail; pinned to the viewport edge on
          desktop, where there is no rail. */}
      <div className="fixed inset-x-0 bottom-[var(--mobile-bottom-nav-space,5rem)] z-20 border-t border-border bg-background lg:bottom-0">
        <div className="mx-auto flex w-full max-w-3xl items-center justify-between gap-3 px-3 py-2 sm:px-4">
          <span className="text-[11px] text-muted-foreground">
            {dirty ? copy.unsaved : copy.saved}
          </span>
          <div className="flex items-center gap-2">
            {dirty && (
              <Button variant="outline" size="sm" className="rounded-none" onClick={reset}>
                {copy.reset}
              </Button>
            )}
            <Button size="sm" className="rounded-none" onClick={() => void save()} disabled={!dirty || saving}>
              {saving ? copy.saving : copy.save}
            </Button>
          </div>
        </div>
      </div>

      <Dialog open={pendingPreset !== null} onOpenChange={(v) => !v && setPendingPreset(null)}>
        <DialogContent className="rounded-none border-border sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base">{copy.applyTitle}</DialogTitle>
            <DialogDescription className="text-xs leading-relaxed">{copy.applyDesc}</DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button variant="outline" className="rounded-none" onClick={() => setPendingPreset(null)}>
              {copy.cancel}
            </Button>
            <Button className="rounded-none" onClick={() => pendingPreset && void applyPreset(pendingPreset)}>
              {copy.applyConfirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </main>
  );
}
