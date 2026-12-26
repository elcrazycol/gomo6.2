import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ChevronLeft, Camera } from "lucide-react";
import { api } from "@/integrations/api/compat";
import { apiClient } from "@/integrations/api/client";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PentagramLoader } from "@/components/PentagramLoader";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { storageUrl, uploadFile } from "@/utils/storage";
import { dispatchProfileCacheInvalidate } from "@/utils/profileCustomization";

// The crop dialog is the same one the profile uses; split out so the privacy
// page stays light until the owner actually picks an image.
const AvatarCropper = lazy(() => import("@/components/AvatarCropper").then((m) => ({ default: m.AvatarCropper })));

type Audience = "everyone" | "friends" | "nobody";
type Preset = "public" | "private" | "anonymous" | "custom";

interface PrivacyConfig {
  preset: Preset;
  anonymous_mode: boolean;
  profile_visibility: Audience;
  avatar_visibility: Audience;
  banner_visibility: Audience;
  bio_visibility: Audience;
  flair_visibility: Audience;
  counters_visibility: Audience;
  drops_visibility: Audience;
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
  /** Stored media key of the stand-in shown when the avatar is hidden. */
  public_avatar_url?: string;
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
  show_in_leaderboard: boolean;
  show_pass_level: boolean;
  show_forward_username: boolean;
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

/**
 * One row of the privacy list. `extra` marks the screens that carry controls
 * beyond the audience radios: the avatar screen owns the public avatar, the
 * stats screen owns the detailed/meter switches.
 */
type Extra = "avatar" | "stats" | "yesno";
type Group = "profile" | "content" | "presence" | "interactions" | "search";

interface FieldDef {
  key: keyof PrivacyConfig;
  group: Group;
  extra?: Extra;
}

const FIELDS: FieldDef[] = [
  { key: "profile_visibility", group: "profile" },
  { key: "avatar_visibility", group: "profile", extra: "avatar" },
  { key: "avatar_history_visibility", group: "profile" },
  { key: "banner_visibility", group: "profile" },
  { key: "flair_visibility", group: "profile" },
  { key: "bio_visibility", group: "profile" },
  { key: "counters_visibility", group: "profile" },
  { key: "drops_visibility", group: "profile" },
  { key: "join_date_visibility", group: "profile" },
  { key: "public_id_visibility", group: "profile" },
  { key: "badges_visibility", group: "profile" },
  { key: "theme_visibility", group: "profile" },
  { key: "show_in_leaderboard", group: "profile" },
  { key: "show_pass_level", group: "profile" },
  { key: "threads_visibility", group: "content" },
  { key: "replies_visibility", group: "content" },
  { key: "wall_visibility", group: "content" },
  { key: "gifts_visibility", group: "content" },
  { key: "achievements_visibility", group: "content" },
  { key: "stats_visibility", group: "content", extra: "stats" },
  { key: "online_visibility", group: "presence" },
  { key: "last_seen_visibility", group: "presence" },
  { key: "dm_policy", group: "interactions" },
  { key: "show_forward_username", group: "interactions", extra: "yesno" },
  { key: "wall_posts_policy", group: "interactions" },
  { key: "follows_policy", group: "interactions" },
  { key: "search_users", group: "search" },
  { key: "search_content", group: "search" },
  { key: "search_by_username", group: "search" },
  { key: "search_by_public_id", group: "search" },
  { key: "search_engines", group: "search" },
];

const GROUPS: Group[] = ["profile", "content", "presence", "interactions", "search"];

const STAT_KEYS = ["aura", "posts", "comments", "likes", "time"] as const;

type Copy = Record<string, string>;

const COPY = {
  ru: {
    title: "Приватность",
    back: "Настройки",
    backShort: "Назад",
    save: "Сохранить",
    cancel: "Отмена",
    saving: "Сохраняем…",
    saved: "Сохранено",
    saveError: "Не удалось сохранить",
    everyone: "Все",
    friends: "Друзья",
    nobody: "Никто",
    on: "Вкл",
    off: "Выкл",
    allowed: "Разрешено",
    preset_row: "Пресет приватности",
    preset_hint: "Пресет меняет все настройки сразу. После правки любого пункта он станет «Свой».",
    preset_active_hint: "Сейчас:",
    preset_public: "Публичный",
    preset_public_desc: "Всё видно всем.",
    preset_private: "Приватный профиль",
    preset_private_desc: "Профиль и контент — только друзьям.",
    preset_anonymous: "Анонимный режим",
    preset_anonymous_desc: "Профиль исчезает, контент — от «anon».",
    preset_custom: "Свой",
    preset_unknown: "Не удалось применить пресет",
    preset_pick: "Выберите пресет",
    warning: "Профиль скрыт, но записи видны. Если это не задумано — скройте «Записи».",
    anonymousWarning: "Анонимный режим скрывает личность, но контент остаётся видимым от «anon».",
    public_avatar_update: "Обновить публичный аватар",
    public_avatar_remove: "Удалить публичный аватар",
    public_avatar_hint: "Публичный аватар видят те, кому аватар скрыт. Он хранится на нашем сервере, как обычный аватар.",
    public_avatar_uploading: "Загружаем…",
    public_avatar_error: "Не удалось загрузить аватар",
    public_avatar_crop: "Публичный аватар",
    detailed_stats: "Подробная статистика",
    detailed_stats_hint: "Графики и разбивка по метрикам.",
    stats_metrics: "Метрики",
    stat_aura: "Аура",
    stat_posts: "Посты",
    stat_comments: "Комментарии",
    stat_likes: "Апвоуты",
    stat_time: "Время на сайте",

    profile_visibility: "Страница профиля",
    profile_visibility_question: "Кто может открыть профиль",
    profile_visibility_hint: "Кто видит профиль целиком: поля, контент и оформление.",
    avatar_visibility: "Аватар",
    avatar_visibility_question: "Кто видит мой аватар",
    avatar_visibility_hint: "Аватар в профиле, лентах и списках. Тем, кому он скрыт, показывается публичный аватар.",
    avatar_history_visibility: "История аватаров",
    avatar_history_visibility_question: "Кто видит историю аватаров",
    avatar_history_visibility_hint: "Прошлые аватары и даты. Скрытый аватар скрывает и историю.",
    banner_visibility: "Баннер",
    banner_visibility_question: "Кто видит баннер",
    banner_visibility_hint: "Фоновая картинка профиля.",
    flair_visibility: "Флейр",
    flair_visibility_question: "Кто видит мой флейр",
    flair_visibility_hint: "Короткая подпись под ником в шапке профиля.",
    bio_visibility: "О себе",
    bio_visibility_question: "Кто видит «О себе»",
    bio_visibility_hint: "Био и оформленное описание.",
    counters_visibility: "Счётчики",
    counters_visibility_question: "Кто видит счётчики",
    counters_visibility_hint: "Посты, треды, лайки, просмотры, гамма, подписчики, подписки, друзья.",
    drops_visibility: "Баланс в профиле",
    drops_visibility_question: "Кто видит баланс дропсов",
    drops_visibility_hint: "Показывать баланс дропсов в профиле и в карточке чата. По умолчанию — никто.",
    join_date_visibility: "Дата регистрации",
    join_date_visibility_question: "Кто видит дату регистрации",
    join_date_visibility_hint: "Когда создан аккаунт.",
    public_id_visibility: "Публичный номер",
    public_id_visibility_question: "Кто видит публичный номер",
    public_id_visibility_hint: "Короткий номер в ссылках /profile/<n>.",
    badges_visibility: "Бейджи и ник-стиль",
    badges_visibility_question: "Кто видит бейджи и ник-стиль",
    badges_visibility_hint: "CSS ника, бейдж, никнейм-эмодзи.",
    theme_visibility: "Тема профиля",
    theme_visibility_question: "Кто видит тему профиля",
    theme_visibility_hint: "Цвета и оформление профиля.",
    show_in_leaderboard: "В лидерборде",
    show_in_leaderboard_hint: "Показывать вас в лидерборде Activity Pass. Если выключить, вы не будете видны в рейтинге сезона.",
    show_forward_username: "Показывать @username при пересылке",
    show_forward_username_hint: "Когда кто-то пересылает ваши сообщения, показывать ваш @username в шапке «Переслано от». Если выключить — останется просто «Переслано от». Уже отправленные пересылки не изменятся.",
    yes: "Да",
    no: "Нет",
    show_pass_level: "Уровень у никнейма",
    show_pass_level_hint: "Показывать кружок с уровнем Activity Pass слева от вашего никнейма. Если выключить, кружок исчезнет везде.",
    threads_visibility: "Записи",
    threads_visibility_question: "Кто видит мои записи",
    threads_visibility_hint: "Треды, созданные вами.",
    replies_visibility: "Ответы и комментарии",
    replies_visibility_question: "Кто видит мои ответы",
    replies_visibility_hint: "Ваши ответы в тредах и комментарии.",
    wall_visibility: "Стена",
    wall_visibility_question: "Кто видит мою стену",
    wall_visibility_hint: "Посты на вашей стене.",
    gifts_visibility: "Подарки",
    gifts_visibility_question: "Кто видит мои подарки",
    gifts_visibility_hint: "Подарки и их отправители.",
    achievements_visibility: "Достижения",
    achievements_visibility_question: "Кто видит мои достижения",
    achievements_visibility_hint: "Ачивки и награды.",
    stats_visibility: "Статистика",
    stats_visibility_question: "Кто видит статистику",
    stats_visibility_hint: "Раздел статистики в профиле и разбивка по метрикам.",
    online_visibility: "Статус «в сети»",
    online_visibility_question: "Кто видит, что я онлайн",
    online_visibility_hint: "Кто видит, что вы онлайн прямо сейчас.",
    last_seen_visibility: "Последний визит",
    last_seen_visibility_question: "Кто видит время последнего визита",
    last_seen_visibility_hint: "Точное «был(а) …».",
    dm_policy: "Кто может писать в личку",
    dm_policy_question: "Кто может писать мне в личку",
    dm_policy_hint: "Личные сообщения от других людей.",
    wall_posts_policy: "Кто может писать на стене",
    wall_posts_policy_question: "Кто может писать на моей стене",
    wall_posts_policy_hint: "Посты других людей на вашей стене.",
    follows_policy: "Кто может подписываться",
    follows_policy_question: "Кто может подписываться на меня",
    follows_policy_hint: "Подписка не открывает приватный контент — его видят только друзья.",
    search_users: "В поиске людей",
    search_users_question: "Находить меня в поиске людей",
    search_users_hint: "Ваш профиль в результатах поиска пользователей.",
    search_content: "В поиске контента",
    search_content_question: "Показывать мои записи в поиске",
    search_content_hint: "Ваши записи в результатах поиска.",
    search_by_username: "Поиск по нику",
    search_by_username_question: "Находить меня по нику",
    search_by_username_hint: "Можно ли найти вас, введя ник.",
    search_by_public_id: "Поиск по номеру",
    search_by_public_id_question: "Находить меня по публичному номеру",
    search_by_public_id_hint: "Можно ли открыть профиль по /profile/<n>.",
    search_engines: "Индексация поисковиками",
    search_engines_question: "Индексировать профиль поисковиками",
    search_engines_hint: "Разрешить Google/Яндексу показывать профиль.",
  },
  en: {
    title: "Privacy",
    back: "Settings",
    backShort: "Back",
    save: "Save",
    cancel: "Cancel",
    saving: "Saving…",
    saved: "Saved",
    saveError: "Could not save",
    everyone: "Everybody",
    friends: "My contacts",
    nobody: "Nobody",
    on: "On",
    off: "Off",
    allowed: "Allowed",
    preset_row: "Privacy preset",
    preset_hint: "A preset sets everything at once. Editing any row turns it into Custom.",
    preset_active_hint: "Now:",
    preset_public: "Public",
    preset_public_desc: "Everything is visible.",
    preset_private: "Private profile",
    preset_private_desc: "Profile and content for friends only.",
    preset_anonymous: "Anonymous mode",
    preset_anonymous_desc: "Profile disappears; content is from anon.",
    preset_custom: "Custom",
    preset_unknown: "Could not apply the preset",
    preset_pick: "Pick a preset",
    warning: "The profile is hidden but posts are visible. Hide Posts too if that is not intended.",
    anonymousWarning: "Anonymous mode hides identity, but content remains visible as anon.",
    public_avatar_update: "Update public avatar",
    public_avatar_remove: "Remove public avatar",
    public_avatar_hint: "People your avatar is hidden from see this one instead. It is stored on our server like a regular avatar.",
    public_avatar_uploading: "Uploading…",
    public_avatar_error: "Could not upload the avatar",
    public_avatar_crop: "Public avatar",
    detailed_stats: "Detailed statistics",
    detailed_stats_hint: "Charts and per-metric breakdown.",
    stats_metrics: "Metrics",
    stat_aura: "Aura",
    stat_posts: "Posts",
    stat_comments: "Comments",
    stat_likes: "Upvotes",
    stat_time: "Time on site",

    profile_visibility: "Profile page",
    profile_visibility_question: "Who can open my profile",
    profile_visibility_hint: "Who sees the whole profile: fields, content and appearance.",
    avatar_visibility: "Avatar",
    avatar_visibility_question: "Who can see my avatar",
    avatar_visibility_hint: "The avatar in profiles, feeds and lists. Everyone else sees the public avatar.",
    avatar_history_visibility: "Avatar history",
    avatar_history_visibility_question: "Who can see my avatar history",
    avatar_history_visibility_hint: "Past avatars and dates. A hidden avatar hides the history too.",
    banner_visibility: "Banner",
    banner_visibility_question: "Who can see my banner",
    banner_visibility_hint: "The profile background image.",
    flair_visibility: "Flair",
    flair_visibility_question: "Who can see my flair",
    flair_visibility_hint: "Short tagline under your handle in the profile header.",
    bio_visibility: "Bio",
    bio_visibility_question: "Who can see my bio",
    bio_visibility_hint: "Bio and rich description.",
    counters_visibility: "Counters",
    counters_visibility_question: "Who can see my counters",
    counters_visibility_hint: "Posts, threads, likes, views, aura, subscribers, subscriptions, friends.",
    drops_visibility: "Drops balance in profile",
    drops_visibility_question: "Who can see my drops balance",
    drops_visibility_hint: "Show the drops balance in the profile and the chat card. Defaults to nobody.",
    join_date_visibility: "Join date",
    join_date_visibility_question: "Who can see my join date",
    join_date_visibility_hint: "When the account was created.",
    public_id_visibility: "Public number",
    public_id_visibility_question: "Who can see my public number",
    public_id_visibility_hint: "Short /profile/<n> number.",
    badges_visibility: "Badges and name style",
    badges_visibility_question: "Who can see my badges and name style",
    badges_visibility_hint: "Name CSS, badge, nickname emoji.",
    theme_visibility: "Profile theme",
    theme_visibility_question: "Who can see my profile theme",
    theme_visibility_hint: "Profile colours and appearance.",
    show_in_leaderboard: "In the leaderboard",
    show_in_leaderboard_hint: "Show you on the Activity Pass leaderboard. When off, you are hidden from the season ranking.",
    show_forward_username: "Show @username in forwards",
    show_forward_username_hint: "When someone forwards your messages, show your @username in the “Forwarded from” header. When off, it just says “Forwarded from”. Already sent forwards do not change.",
    yes: "Yes",
    no: "No",
    show_pass_level: "Level next to nickname",
    show_pass_level_hint: "Show the Activity Pass level circle left of your nickname. When off, the circle disappears everywhere.",
    threads_visibility: "Posts",
    threads_visibility_question: "Who can see my posts",
    threads_visibility_hint: "Threads you create.",
    replies_visibility: "Replies and comments",
    replies_visibility_question: "Who can see my replies",
    replies_visibility_hint: "Your replies and comments.",
    wall_visibility: "Wall",
    wall_visibility_question: "Who can see my wall",
    wall_visibility_hint: "Posts on your wall.",
    gifts_visibility: "Gifts",
    gifts_visibility_question: "Who can see my gifts",
    gifts_visibility_hint: "Gifts and their senders.",
    achievements_visibility: "Achievements",
    achievements_visibility_question: "Who can see my achievements",
    achievements_visibility_hint: "Achievements and awards.",
    stats_visibility: "Statistics",
    stats_visibility_question: "Who can see my statistics",
    stats_visibility_hint: "The stats section and the per-metric breakdown.",
    online_visibility: "Online status",
    online_visibility_question: "Who can see that I am online",
    online_visibility_hint: "Who sees that you are online right now.",
    last_seen_visibility: "Last seen",
    last_seen_visibility_question: "Who can see my last seen",
    last_seen_visibility_hint: "The exact “last seen” time.",
    dm_policy: "Who can send DMs",
    dm_policy_question: "Who can send me direct messages",
    dm_policy_hint: "Direct messages from other people.",
    wall_posts_policy: "Who can post on the wall",
    wall_posts_policy_question: "Who can post on my wall",
    wall_posts_policy_hint: "Other people's posts on your wall.",
    follows_policy: "Who can follow me",
    follows_policy_question: "Who can follow me",
    follows_policy_hint: "Following never unlocks private content — only friends can see it.",
    search_users: "In user search",
    search_users_question: "Find me in user search",
    search_users_hint: "Your profile in people search results.",
    search_content: "In content search",
    search_content_question: "Show my posts in search",
    search_content_hint: "Your posts in search results.",
    search_by_username: "Search by username",
    search_by_username_question: "Find me by username",
    search_by_username_hint: "Can people find you by typing your username.",
    search_by_public_id: "Search by number",
    search_by_public_id_question: "Find me by public number",
    search_by_public_id_hint: "Can people open /profile/<n>.",
    search_engines: "Search engine indexing",
    search_engines_question: "Index my profile in search engines",
    search_engines_hint: "Allow Google/Bing to show the profile.",
  },
} as const;

const unwrapPrivacy = (data: PrivacyResponse | PrivacyResponse[] | null | undefined): PrivacyResponse | null =>
  Array.isArray(data) ? (data[0] ?? null) : (data ?? null);

const PRESETS: { id: Exclude<Preset, "custom">; title: string; desc: string }[] = [
  { id: "public", title: "preset_public", desc: "preset_public_desc" },
  { id: "private", title: "preset_private", desc: "preset_private_desc" },
  { id: "anonymous", title: "preset_anonymous", desc: "preset_anonymous_desc" },
];

const presetValueKey = (preset: Preset) => `preset_${preset}`;

/** The right-hand value of a list row: an audience name or Вкл/Выкл. */
const rowValue = (config: PrivacyConfig, key: keyof PrivacyConfig, copy: Copy): string => {
  const value = config[key];
  if (typeof value === "boolean") return value ? copy.on : copy.off;
  if (typeof value === "string") return copy[value] ?? value;
  return "";
};

// ─── Telegram-style building blocks ─────────────────────────────────────────

/** One flat list panel: rows separated by hairlines, no outer chrome. */
const Panel = ({ children, className }: { children: ReactNode; className?: string }) => (
  <div className={cn("divide-y divide-border overflow-hidden border-y border-border", className)}>{children}</div>
);

const RowButton = ({ onClick, children }: { onClick?: () => void; children: ReactNode }) => (
  <button
    type="button"
    onClick={onClick}
    className="flex min-h-[52px] w-full items-center justify-between gap-4 px-3 text-left transition-colors hover:bg-foreground/[0.03] active:bg-foreground/[0.05]"
  >
    {children}
  </button>
);

const Value = ({ children }: { children: ReactNode }) => (
  <span className="shrink-0 text-[15px] leading-tight text-primary">{children}</span>
);

const Question = ({ children }: { children: ReactNode }) => (
  <h2 className="px-1 pb-2 text-xs font-semibold uppercase tracking-[0.08em] text-muted-foreground">{children}</h2>
);

const Hint = ({ children }: { children: ReactNode }) => (
  <p className="px-1 py-2 text-[13px] leading-snug text-muted-foreground">{children}</p>
);

const RadioRow = ({
  checked,
  label,
  onSelect,
}: {
  checked: boolean;
  label: string;
  onSelect: () => void;
}) => (
  <button
    type="button"
    role="radio"
    aria-checked={checked}
    onClick={onSelect}
    className="flex min-h-[52px] w-full items-center gap-4 px-3 text-left transition-colors hover:bg-foreground/[0.03] active:bg-foreground/[0.05]"
  >
    <span
      className={cn(
        "grid h-[22px] w-[22px] shrink-0 place-items-center rounded-full border-2 transition-colors",
        checked ? "border-primary" : "border-muted-foreground/45",
      )}
    >
      {checked && <span className="h-[10px] w-[10px] rounded-full bg-primary" />}
    </span>
    <span className="text-[15px] leading-snug">{label}</span>
  </button>
);

const Switch = ({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    onClick={() => onChange(!checked)}
    className={cn(
      "relative inline-flex h-[30px] w-[50px] shrink-0 items-center rounded-full transition-colors",
      checked ? "bg-primary" : "bg-muted-foreground/35",
    )}
  >
    <span
      className={cn(
        "absolute h-[26px] w-[26px] rounded-full bg-background shadow transition-transform",
        checked ? "translate-x-[22px]" : "translate-x-0.5",
      )}
    />
  </button>
);

const SwitchRow = ({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) => (
  <div className="flex min-h-[52px] items-center justify-between gap-4 px-3">
    <div className="min-w-0">
      <div className="text-[15px] leading-snug">{label}</div>
      {hint && <div className="mt-0.5 text-[12px] leading-snug text-muted-foreground">{hint}</div>}
    </div>
    <Switch checked={checked} onChange={onChange} label={label} />
  </div>
);

const SectionGap = () => <div className="h-5" />;

/** Telegram's bottom action bar: two text buttons, no chrome. */
const ActionBar = ({
  copy,
  saving,
  canSave,
  onCancel,
  onSave,
}: {
  copy: Copy;
  saving: boolean;
  canSave: boolean;
  onCancel: () => void;
  onSave: () => void;
}) => (
  <div className="fixed inset-x-0 bottom-[var(--mobile-bottom-nav-space,5rem)] z-20 border-t border-border bg-background lg:bottom-0">
    <div className="mx-auto flex w-full max-w-xl items-center justify-end gap-6 px-4 py-3">
      <button
        type="button"
        onClick={onCancel}
        className="text-[15px] font-medium text-primary transition-opacity hover:opacity-80"
      >
        {copy.cancel}
      </button>
      <button
        type="button"
        onClick={onSave}
        disabled={saving || !canSave}
        className="text-[15px] font-semibold text-primary transition-opacity hover:opacity-80 disabled:opacity-40"
      >
        {saving ? copy.saving : copy.save}
      </button>
    </div>
  </div>
);

// ─── Page ───────────────────────────────────────────────────────────────────

type Screen =
  | { kind: "preset" }
  | { kind: "field"; def: FieldDef };

export default function PrivacySettings() {
  const { i18n } = useTranslation();
  const copy: Copy = i18n.language?.startsWith("ru") ? COPY.ru : COPY.en;

  const [draft, setDraft] = useState<PrivacyConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [screen, setScreen] = useState<Screen | null>(null);
  const [snapshot, setSnapshot] = useState<PrivacyConfig | null>(null);
  const [presetChoice, setPresetChoice] = useState<Exclude<Preset, "custom"> | null>(null);

  const [cropImage, setCropImage] = useState<string | null>(null);
  const [avatarUploading, setAvatarUploading] = useState(false);
  const publicAvatarInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const resp = await apiClient.request<PrivacyResponse>("/api/v1/privacy/settings");
      const payload = unwrapPrivacy(resp.data as PrivacyResponse | PrivacyResponse[] | null);
      if (!payload) throw new Error("empty response");
      const rawMetrics = payload.settings.stats_metrics || {};
      const normalizedMetrics: Record<string, boolean> = {
        aura: Boolean(rawMetrics.aura),
        posts: Boolean(rawMetrics.posts),
        comments: Boolean(rawMetrics.comments ?? rawMetrics.replies),
        likes: Boolean(rawMetrics.likes ?? rawMetrics.postLikes ?? rawMetrics.threadLikes),
        time: Boolean(rawMetrics.time),
      };
      setDraft({ ...payload.settings, stats_metrics: normalizedMetrics });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load privacy settings");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openField = (def: FieldDef) => {
    if (!draft) return;
    setSnapshot(draft);
    setScreen({ kind: "field", def });
  };

  const openPreset = () => {
    if (!draft) return;
    setSnapshot(draft);
    setPresetChoice(draft.preset === "custom" ? null : draft.preset);
    setScreen({ kind: "preset" });
  };

  const closeScreen = () => {
    setScreen(null);
    setSnapshot(null);
    setPresetChoice(null);
  };

  const cancel = () => {
    if (snapshot) setDraft(snapshot);
    closeScreen();
  };

  const setAudience = (key: keyof PrivacyConfig, value: Audience) => {
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const setBool = (key: keyof PrivacyConfig, value: boolean) => {
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const setMetric = (key: string, value: boolean) => {
    setDraft((prev) => (prev ? { ...prev, stats_metrics: { ...prev.stats_metrics, [key]: value } } : prev));
  };

  const pickPublicAvatar = () => publicAvatarInput.current?.click();

  const readPublicAvatar = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Allow re-selecting the same file.
    event.target.value = "";
    if (!file || !file.type.startsWith("image/")) return;
    const reader = new FileReader();
    reader.onload = (loadEvent) => {
      if (typeof loadEvent.target?.result === "string") setCropImage(loadEvent.target.result);
    };
    reader.readAsDataURL(file);
  };

  const handlePublicAvatarCrop = async (blob?: Blob) => {
    setCropImage(null);
    if (!blob) return;
    setAvatarUploading(true);
    try {
      const { data: { user } } = await api.auth.getUser();
      if (!user) throw new Error("Not authenticated");
      const file = new File([blob], "public_avatar.png", { type: "image/png" });
      const uploaded = await uploadFile(
        "post-images",
        `${user.id}/public_avatar_${Date.now()}.png`,
        file,
        undefined,
        true,
      );
      setDraft((prev) => (prev ? { ...prev, public_avatar_url: uploaded.path } : prev));
    } catch (err) {
      console.error("Failed to upload the public avatar:", err);
      toast.error(copy.public_avatar_error);
    } finally {
      setAvatarUploading(false);
    }
  };

  const dirty = useMemo(() => {
    if (!snapshot || !draft) return false;
    return JSON.stringify(snapshot) !== JSON.stringify(draft);
  }, [snapshot, draft]);

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const body = screen?.kind === "preset"
        ? { preset: presetChoice }
        : { preset: "custom", settings: draft };
      const resp = await apiClient.request<PrivacyResponse>("/api/v1/privacy/settings", {
        method: "PUT",
        body: JSON.stringify(body),
      });
      const payload = unwrapPrivacy(resp.data as PrivacyResponse | PrivacyResponse[] | null);
      if (!payload) throw new Error("empty response");
      const rawMetrics = payload.settings.stats_metrics || {};
      const normalizedMetrics: Record<string, boolean> = {
        aura: Boolean(rawMetrics.aura),
        posts: Boolean(rawMetrics.posts),
        comments: Boolean(rawMetrics.comments ?? rawMetrics.replies),
        likes: Boolean(rawMetrics.likes ?? rawMetrics.postLikes ?? rawMetrics.threadLikes),
        time: Boolean(rawMetrics.time),
      };
      setDraft({ ...payload.settings, stats_metrics: normalizedMetrics });
      // Privacy is baked into every profile row, feed author and hover card the
      // client already holds. Clear them before leaving the screen, otherwise
      // the next page paints the old avatars/flags for up to a cache TTL.
      dispatchProfileCacheInvalidate();
      toast.success(copy.saved);
      closeScreen();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : (screen?.kind === "preset" ? copy.preset_unknown : copy.saveError));
    } finally {
      setSaving(false);
    }
  };

  if (loading || !draft) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <PentagramLoader size="lg" />
      </div>
    );
  }

  const showWarning =
    draft.profile_visibility !== "everyone" &&
    draft.threads_visibility === "everyone" &&
    draft.replies_visibility === "everyone";

  const activePreset: Preset = draft.preset;

  // The crop dialog must be mounted on EVERY screen: the picker lives on the
  // avatar screen, and a dialog rendered only in the list silently swallowed
  // the picked file until the user navigated back.
  const cropDialog = (
      <Dialog open={cropImage !== null} onOpenChange={(open) => !open && setCropImage(null)}>
        <DialogContent className="rounded-none border-border sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-base">{copy.public_avatar_crop}</DialogTitle>
          </DialogHeader>
          {cropImage && (
            <Suspense fallback={null}>
              <AvatarCropper
                imageSrc={cropImage}
                onCropComplete={(blob) => void handlePublicAvatarCrop(blob)}
                onCancel={() => setCropImage(null)}
              />
            </Suspense>
          )}
        </DialogContent>
      </Dialog>
  );

  // ── Detail screen ────────────────────────────────────────────────────────

  const renderFieldScreen = (def: FieldDef) => {
    const value = draft[def.key];
    const title = copy[def.key as string] as string;
    const question = copy[`${def.key as string}_question`] as string | undefined;
    const hint = copy[`${def.key as string}_hint`] as string | undefined;
    const isBool = typeof value === "boolean";

    return (
      <main className="mx-auto w-full max-w-xl pb-32">
        <input ref={publicAvatarInput} type="file" accept="image/*" className="hidden" onChange={readPublicAvatar} />
        {cropDialog}

        <div className="flex items-center px-2 pt-3">
          <button
            type="button"
            onClick={cancel}
            aria-label={copy.backShort}
            className="flex h-10 w-10 items-center justify-center rounded-full text-primary transition-colors hover:bg-foreground/[0.05]"
          >
            <ChevronLeft className="h-6 w-6" />
          </button>
        </div>

        <h1 className="px-4 pb-5 pt-1 text-[22px] font-semibold leading-tight">{title}</h1>

        {isBool ? (
          <div className="space-y-4 px-2 sm:px-3">
            {def.extra === "yesno" ? (
              <Panel>
                <div role="radiogroup" aria-label={title}>
                  <RadioRow
                    checked={value === true}
                    label={copy.yes}
                    onSelect={() => setBool(def.key, true)}
                  />
                  <div className="border-t border-border">
                    <RadioRow
                      checked={value === false}
                      label={copy.no}
                      onSelect={() => setBool(def.key, false)}
                    />
                  </div>
                </div>
              </Panel>
            ) : (
              <Panel>
                <SwitchRow
                  label={copy.allowed}
                  checked={value as boolean}
                  onChange={(next) => setBool(def.key, next)}
                />
              </Panel>
            )}
            {hint && <Hint>{hint}</Hint>}
          </div>
        ) : (
          <div className="space-y-4 px-2 sm:px-3">
            <section>
              {question && <Question>{question}</Question>}
              <Panel>
                <div role="radiogroup" aria-label={question ?? title}>
                  {(["everyone", "friends", "nobody"] as const).map((option) => (
                    <RadioRow
                      key={option}
                      checked={value === option}
                      label={copy[option]}
                      onSelect={() => setAudience(def.key, option)}
                    />
                  ))}
                </div>
              </Panel>
            </section>

            {hint && <Hint>{hint}</Hint>}

            {def.extra === "avatar" && (
              <section>
                <Panel>
                  <RowButton onClick={pickPublicAvatar}>
                    <span className="flex items-center gap-4">
                      <Camera className="h-5 w-5 shrink-0 text-primary" strokeWidth={1.8} />
                      <span className="text-[15px] leading-snug text-primary">
                        {avatarUploading ? copy.public_avatar_uploading : copy.public_avatar_update}
                      </span>
                    </span>
                  </RowButton>
                  {draft.public_avatar_url && (
                    <div className="border-t border-border">
                      <RowButton
                        onClick={() => setDraft((prev) => (prev ? { ...prev, public_avatar_url: "" } : prev))}
                      >
                        <span className="flex items-center gap-4">
                          <img
                            src={storageUrl("post-images", draft.public_avatar_url) || ""}
                            alt=""
                            className="h-7 w-7 shrink-0 rounded-full object-cover"
                          />
                          <span className="text-[15px] leading-snug text-destructive">
                            {copy.public_avatar_remove}
                          </span>
                        </span>
                      </RowButton>
                    </div>
                  )}
                </Panel>
                <Hint>{copy.public_avatar_hint}</Hint>
              </section>
            )}

            {def.extra === "stats" && (
              <>
                <section>
                  <Panel>
                    <SwitchRow
                      label={copy.detailed_stats}
                      hint={copy.detailed_stats_hint}
                      checked={draft.show_detailed_stats}
                      onChange={(next) => setBool("show_detailed_stats", next)}
                    />
                  </Panel>
                </section>
                <section>
                  <Question>{copy.stats_metrics}</Question>
                  <Panel className={cn(!draft.show_detailed_stats && "opacity-55")}>
                    {STAT_KEYS.map((key, index) => (
                      <div key={key} className={cn(index > 0 && "border-t border-border")}>
                        <SwitchRow
                          label={copy[`stat_${key}`] as string}
                          checked={draft.stats_metrics[key] === true}
                          onChange={(next) => {
                            if (!draft.show_detailed_stats) return;
                            setMetric(key, next);
                          }}
                        />
                      </div>
                    ))}
                  </Panel>
                </section>
              </>
            )}

          </div>
        )}

        <ActionBar copy={copy} saving={saving} canSave={dirty} onCancel={cancel} onSave={() => void save()} />
      </main>
    );
  };

  // ── Preset screen ────────────────────────────────────────────────────────

  const renderPresetScreen = () => {
    const selected = presetChoice;
    const description = selected ? (copy[`preset_${selected}_desc`] as string) : copy.preset_pick;

    return (
      <main className="mx-auto w-full max-w-xl pb-32">
        <div className="flex items-center px-2 pt-3">
          <button
            type="button"
            onClick={cancel}
            aria-label={copy.backShort}
            className="flex h-10 w-10 items-center justify-center rounded-full text-primary transition-colors hover:bg-foreground/[0.05]"
          >
            <ChevronLeft className="h-6 w-6" />
          </button>
        </div>

        <h1 className="px-4 pb-5 pt-1 text-[22px] font-semibold leading-tight">{copy.preset_row}</h1>

        <div className="space-y-4 px-2 sm:px-3">
          <Panel>
            <div role="radiogroup" aria-label={copy.preset_row}>
              {PRESETS.map((preset) => (
                <RadioRow
                  key={preset.id}
                  checked={selected === preset.id}
                  label={copy[preset.title] as string}
                  onSelect={() => setPresetChoice(preset.id)}
                />
              ))}
            </div>
          </Panel>
          <Hint>{description}</Hint>
          <Hint>{copy.preset_hint}</Hint>
        </div>

        <ActionBar
          copy={copy}
          saving={saving}
          canSave={selected !== null}
          onCancel={cancel}
          onSave={() => void save()}
        />
      </main>
    );
  };

  // ── List screen ──────────────────────────────────────────────────────────

  if (screen) {
    return screen.kind === "preset" ? renderPresetScreen() : renderFieldScreen(screen.def);
  }

  return (
    <main className="mx-auto w-full max-w-xl pb-24">
      <header className="px-4 pb-4 pt-4">
        <Link
          to="/settings"
          className="inline-flex items-center gap-1 text-[13px] text-muted-foreground transition-colors hover:text-foreground"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
          {copy.back}
        </Link>
        <h1 className="mt-2 text-[28px] font-semibold leading-tight tracking-tight text-primary">
          {copy.title}
        </h1>
      </header>

      <div className="px-2 sm:px-3">
        <Panel>
          <RowButton onClick={openPreset}>
            <span className="text-[15px] leading-snug">{copy.preset_row}</span>
            <Value>{copy[presetValueKey(activePreset)] as string}</Value>
          </RowButton>
        </Panel>

        {(showWarning || draft.anonymous_mode) && (
          <p className="mt-4 border-l border-warning px-3 py-3 text-[13px] leading-snug text-warning">
            {showWarning ? copy.warning : copy.anonymousWarning}
          </p>
        )}

        {GROUPS.map((group) => (
          <div key={group}>
            <SectionGap />
            <Panel>
              {FIELDS.filter((field) => field.group === group).map((field, index) => (
                <div key={field.key as string} className={cn(index > 0 && "border-t border-border")}>
                  <RowButton onClick={() => openField(field)}>
                    <span className="text-[15px] leading-snug">{copy[field.key as string] as string}</span>
                    <Value>
                      {field.extra === "yesno"
                        ? (draft[field.key] ? copy.yes : copy.no)
                        : rowValue(draft, field.key, copy)}
                    </Value>
                  </RowButton>
                </div>
              ))}
            </Panel>
          </div>
        ))}
      </div>

      {cropDialog}
    </main>
  );
}
