import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { motion, useReducedMotion } from "motion/react";
import {
  Blend,
  Check,
  Dices,
  Monitor,
  Moon,
  MousePointerClick,
  Palette,
  PanelRight,
  PanelTop,
  PlayCircle,
  Rows3,
  RotateCcw,
  Search,
  Send,
  Shuffle,
  Sun,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { PublishButton } from "@/components/PublishButton";
import { HEADER_BEHAVIORS, type HeaderBehavior } from "@/lib/headerBehavior";
import { NAVIGATION_STYLES } from "@/lib/navigationStyle";
import { PUBLISH_BUTTON_STYLES, type PublishButtonStyle } from "@/lib/publishButtonStyle";
import { TRANSITION_STYLES } from "@/lib/viewTransitions";
import { MR_RANDOM_COUNT_OPTIONS } from "@/lib/mrRandom";
import { springFor } from "@/lib/motion";
import {
  CUSTOM_THEMES_EVENT,
  getAllThemes,
  prefersDarkSystem,
  type ThemeDef,
  type ThemeModePref,
} from "@/theme";
import { Segmented, SETTING_BLOCK_CHROME, SETTING_SELECT_TRIGGER, SettingBlock, SettingGroup, SettingRow } from "./SettingRow";
import { handleNavArrowKeys } from "./navKeyboard";
import { ThemeBuilder } from "./ThemeBuilder";
import type { AppearanceSettings } from "./useAppearanceSettings";
import { cn } from "@/lib/utils";

/* ── Local data ──────────────────────────────────────────────────────────── */

/**
 * The appearance section hosts too many settings for a single scroll, so it is
 * split into three sub-views. `view` lives in the section owner (Settings.tsx)
 * so the URL — and the global settings search — can point straight at one.
 */
export type AppearanceSubView = "themes" | "interface";

const APPEARANCE_SUB_VIEWS: Array<{ value: AppearanceSubView; labelKey: string }> = [
  { value: "themes", labelKey: "settings2.appearanceTabThemes" },
  { value: "interface", labelKey: "settings2.appearanceTabInterface" },
];

export const resolveAppearanceSubView = (raw: string | null): AppearanceSubView =>
  APPEARANCE_SUB_VIEWS.some((v) => v.value === raw) ? (raw as AppearanceSubView) : "themes";

/**
 * Theme palette: the theme's key colours as straight vertical bands spanning
 * the full height of the row — background, card, primary, accent, foreground.
 */
const THEME_PREVIEW_TOKENS = ["--background", "--card", "--primary", "--accent", "--foreground"] as const;

const ThemePreview = ({ theme, dark }: { theme: ThemeDef; dark: boolean }) => {
  const preferred = dark ? "dark" : "light";
  const mode = theme.supports.includes(preferred) ? preferred : theme.supports[0];
  const tokens = theme.tokens[mode];
  if (!tokens) return null;
  const vars: Record<string, string> = { ...tokens, "--radius": theme.radius };
  return (
    <span
      aria-hidden="true"
      className="relative block w-1/2 shrink-0 self-stretch"
      style={vars as CSSProperties}
    >
      <span className="absolute inset-0 flex">
        {THEME_PREVIEW_TOKENS.map((token) => (
          <span
            key={token}
            className="h-full flex-1 border-r border-border/25 last:border-r-0"
            style={{ backgroundColor: `oklch(var(${token}))` }}
          />
        ))}
      </span>
    </span>
  );
};

const HEADER_PILL = "rounded-lg border-border bg-transparent hover:bg-foreground/[0.04]";
/** Inputs / selects in the settings shell — flat, transparent, soft border. */

const MODE_OPTIONS: Array<{ value: ThemeModePref; labelKey: string; icon: typeof Sun }> = [
  { value: "light", labelKey: "settings2.modeLight", icon: Sun },
  { value: "dark", labelKey: "settings2.modeDark", icon: Moon },
  { value: "system", labelKey: "settings2.modeSystem", icon: Monitor },
];

const AUTOPLAY_OPTIONS = [
  { value: "always" as const, labelKey: "settings.autoplayAlways" },
  { value: "wifi" as const, labelKey: "settings.autoplayWifi" },
  { value: "never" as const, labelKey: "settings.autoplayNever" },
];

const NICKNAME_CLICK_OPTIONS = [
  { value: "profile" as const, labelKey: "settings2.nicknameClickProfile" },
  { value: "mini" as const, labelKey: "settings2.nicknameClickMini" },
];

const HEADER_KEYS: Record<HeaderBehavior, { label: string; desc: string }> = {
  fixed: { label: "settings2.headerFixed", desc: "settings2.headerFixedDesc" },
  "auto-hide": { label: "settings2.headerAutoHide", desc: "settings2.headerAutoHideDesc" },
};


const PUBLISH_KEYS: Record<PublishButtonStyle, { label: string; desc: string }> = {
  "gradient-pill": { label: "settings2.pubGradient", desc: "settings2.pubGradientDesc" },
  "send-circle": { label: "settings2.pubCircle", desc: "settings2.pubCircleDesc" },
  "text-link": { label: "settings2.pubText", desc: "settings2.pubTextDesc" },
  "neon-pill": { label: "settings2.pubNeon", desc: "settings2.pubNeonDesc" },
  "icon-pill": { label: "settings2.pubIcon", desc: "settings2.pubIconDesc" },
};

/* ── Section ─────────────────────────────────────────────────────────────── */

interface AppearanceSectionProps {
  appearance: AppearanceSettings;
  view: AppearanceSubView;
  onViewChange: (view: AppearanceSubView) => void;
}

export const AppearanceSection = ({ appearance, view, onViewChange }: AppearanceSectionProps) => {
  const { t } = useTranslation();
  const prefersReducedMotion = useReducedMotion();
  const { resetAppearance } = appearance;

  const [allThemes, setAllThemes] = useState<ThemeDef[]>(() => getAllThemes());

  // Swatches (and the builder preview) follow the chosen mode button — not the
  // current theme's resolved mode — so a single-mode theme can't force every
  // preview into its own mode.
  const previewDark = appearance.modePref === "dark" ? true : appearance.modePref === "light" ? false : prefersDarkSystem();

  useEffect(() => {
    const sync = () => setAllThemes(getAllThemes());
    window.addEventListener(CUSTOM_THEMES_EVENT, sync);
    return () => window.removeEventListener(CUSTOM_THEMES_EVENT, sync);
  }, []);

  return (
    <div className="space-y-4">
      {/* Sub-view tabs — flat underline strip. */}
      <div className="flex items-center gap-1 border-b border-border" role="tablist" aria-label={t("settings.appearance")}>
        {APPEARANCE_SUB_VIEWS.map((sub) => {
          const active = sub.value === view;
          return (
            <button
              key={sub.value}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onViewChange(sub.value)}
              className={cn(
                "relative min-w-0 flex-1 px-2 py-2.5 text-xs font-medium transition-colors sm:px-3 sm:text-sm",
                active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {t(sub.labelKey)}
              {active && (
                <motion.span
                  layoutId="settings-appearance-tab-underline"
                  transition={springFor("snappy", prefersReducedMotion)}
                  className="absolute inset-x-0 -bottom-[2px] h-0.5 bg-primary"
                />
              )}
            </button>
          );
        })}
      </div>

      <div key={view} className="space-y-4">
        {view === "themes" && (
          <ThemesView
            appearance={appearance}
            previewDark={previewDark}
            allThemes={allThemes}
          />
        )}
        {view === "interface" && <InterfaceView appearance={appearance} />}
      </div>

      {/* ── Сброс ──────────────────────────────────────────────────────── */}
      <SettingGroup divided={false}>
        <SettingRow
          icon={RotateCcw}
          title={t("settings2.resetTitle")}
          description={t("settings2.resetDesc")}
        >
          <Button
            variant="outline"
            size="sm"
            className={cn("shrink-0 gap-2 text-destructive hover:bg-destructive/10 hover:text-destructive", HEADER_PILL)}
            onClick={resetAppearance}
          >
            <RotateCcw className="h-4 w-4" />
            {t("settings2.resetAction")}
          </Button>
        </SettingRow>
      </SettingGroup>
    </div>
  );
};

/* ── Themes view ─────────────────────────────────────────────────────────── */

type ThemeFilter = "all" | "custom" | "a11y";

function ThemesView({
  appearance,
  previewDark,
  allThemes,
}: {
  appearance: AppearanceSettings;
  previewDark: boolean;
  allThemes: ThemeDef[];
}) {
  const { t } = useTranslation();
  const {
    colorTheme, modePref,
    setColorTheme, setModePref, randomTheme,
  } = appearance;

  const [filter, setFilter] = useState<ThemeFilter>("all");
  const [nameQuery, setNameQuery] = useState("");

  const themeTitle = useCallback(
    (theme: ThemeDef) => theme.custom ? theme.name || t("settings2.builderUntitled") : t(`settings.${theme.nameKey}`),
    [t],
  );

  const visibleThemes = useMemo(() => {
    const q = nameQuery.trim().toLowerCase();
    return allThemes.filter((theme) => {
      if (filter === "custom") {
        if (!theme.custom) return false;
      } else if (filter !== "all") {
        if (theme.group !== filter) return false;
      }
      if (q && !themeTitle(theme).toLowerCase().includes(q)) return false;
      return true;
    });
  }, [allThemes, filter, nameQuery, themeTitle]);

  const renderThemeRow = (theme: ThemeDef) => {
    const title = themeTitle(theme);
    const selected = colorTheme === theme.id;
    return (
      <div
        key={theme.id}
        role="radio"
        aria-checked={selected}
        tabIndex={0}
        data-nav-item
        onClick={() => setColorTheme(theme.id)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            setColorTheme(theme.id);
          }
        }}
        className={cn(
          "group/tile flex w-full cursor-pointer items-stretch gap-3 overflow-hidden text-left outline-none transition-colors",
          "focus-visible:ring-2 focus-visible:ring-ring/60",
          selected ? "bg-primary/[0.05]" : "hover:bg-foreground/[0.03]",
        )}
      >
        <ThemePreview theme={theme} dark={previewDark} />
        <span className="flex min-w-0 flex-1 items-center gap-3 py-1.5 pr-2">
          <span className="min-w-0 flex-1 truncate text-sm font-medium" title={title}>
            {title}
          </span>
          <span
            className={cn(
              "grid h-5 w-5 shrink-0 place-items-center rounded-full border transition-colors",
              selected ? "border-primary bg-primary text-primary-foreground" : "border-transparent",
            )}
          >
            {selected && <Check className="h-3 w-3" strokeWidth={3} />}
          </span>
        </span>
      </div>
    );
  };

  return (
    <SettingGroup divided={false}>
      <SettingBlock
        id="set-theme"
        title={t("settings.themes")}
        icon={Palette}
        action={
          <div id="set-mode" className="flex scroll-mt-28 items-center gap-2">
            <Segmented
              aria-label={t("settings.darkMode")}
              value={modePref}
              onChange={setModePref}
              compactMobile
              options={MODE_OPTIONS.map((option) => ({ value: option.value, label: t(option.labelKey), icon: option.icon }))}
            />
            <Button
              variant="outline"
              size="icon"
              className={cn("h-8 w-8 shrink-0", HEADER_PILL)}
              aria-label={t("settings2.themeRandom")}
              title={t("settings2.themeRandom")}
              onClick={randomTheme}
            >
              <Shuffle className="h-4 w-4" />
            </Button>
          </div>
        }
      >
        {/* Filter + name search — one compact toolbar instead of a chip cloud. */}
        <div className="mb-3 flex items-center gap-2">
          <Select value={filter} onValueChange={(value) => setFilter(value as ThemeFilter)}>
            <SelectTrigger
              className="h-8 w-auto max-w-[46vw] shrink-0 justify-end gap-1.5 rounded-none border-0 bg-transparent px-0 py-0 text-xs font-medium shadow-none focus:outline-none focus:ring-0 focus-visible:ring-2 focus-visible:ring-ring/60 [&>span]:truncate [&>svg]:h-3.5 [&>svg]:w-3.5 [&>svg]:opacity-50"
              aria-label={t("settings2.themeFilterAll")}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("settings2.themeFilterAll")} · {allThemes.length}</SelectItem>
              <SelectItem value="custom">{t("settings2.themeFilterMine")} · {allThemes.filter((theme) => theme.custom).length}</SelectItem>
              <SelectItem value="a11y">{t("settings2.themeGroupA11y")} · {allThemes.filter((theme) => theme.group === "a11y").length}</SelectItem>
            </SelectContent>
          </Select>
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={nameQuery}
              onChange={(event) => setNameQuery(event.target.value)}
              placeholder={t("settings2.themeSearchPlaceholder")}
              aria-label={t("settings2.themeSearchPlaceholder")}
              className="h-9 rounded-lg border-border bg-transparent pl-9 pr-9 text-sm focus-visible:border-primary/50"
            />
            {nameQuery && (
              <button
                type="button"
                aria-label={t("settings2.clearSearch")}
                onClick={() => setNameQuery("")}
                className="absolute right-3 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* One full-width row per theme with a live miniature preview. */}
        <div className="divide-y divide-border border-y border-border" onKeyDown={handleNavArrowKeys}>
          {visibleThemes.map(renderThemeRow)}
        </div>
        {visibleThemes.length === 0 && (
          <p className="py-8 text-center text-sm text-muted-foreground">{t("settings2.themeSearchEmpty")}</p>
        )}

        {/* The builder stays in the themes view but collapsed — its open
            state is internal and docks below the gallery. */}
        <div className="mt-4">
          <ThemeBuilder
            colorTheme={colorTheme}
            modePref={modePref}
            isDarkMode={previewDark}
            setColorTheme={setColorTheme}
          />
        </div>
      </SettingBlock>
    </SettingGroup>
  );
};

/* ── Interface view (поведение интерфейса + медиа) ───────────────────────── */

function InterfaceView({ appearance }: { appearance: AppearanceSettings }) {
  const { t } = useTranslation();
  const {
    autoplayMode, headerBehavior, mrRandomCount, navigationStyle, nicknameClickBehavior, publishStyle, transitionStyle,
    storiesRailHidden, setStoriesRailHidden,
    setAutoplayMode, setHeaderBehavior, setMrRandomCount, setNavigationStyle, setNicknameClickBehavior, setPublishStyle, setTransitionStyle,
  } = appearance;
  const rowClass = SETTING_BLOCK_CHROME;

  return (
    <SettingGroup divided={false}>
        <SettingRow
          className={rowClass}
          id="set-transitions"
          icon={Blend}
          title={t("settings2.transitions")}
        >
          <Select
            value={transitionStyle}
            onValueChange={(value) => setTransitionStyle(value as typeof transitionStyle)}
          >
            <SelectTrigger className={SETTING_SELECT_TRIGGER} aria-label={t("settings2.transitions")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TRANSITION_STYLES.map((style) => (
                <SelectItem key={style.id} value={style.id}>
                  {style.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>

        <SettingRow
          className={rowClass}
          id="set-header"
          icon={PanelTop}
          title={t("settings2.headerBehavior")}
        >
          <Select value={headerBehavior} onValueChange={(value) => setHeaderBehavior(value as HeaderBehavior)}>
            <SelectTrigger className={SETTING_SELECT_TRIGGER} aria-label={t("settings2.headerBehavior")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {HEADER_BEHAVIORS.map((behavior) => (
                <SelectItem key={behavior.id} value={behavior.id}>
                  {t(HEADER_KEYS[behavior.id].label)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>

        <SettingRow
          className={rowClass}
          id="set-navigation"
          icon={PanelRight}
          title={t("settings2.navigationStyle")}
        >
          <Select value={navigationStyle} onValueChange={(value) => setNavigationStyle(value as typeof navigationStyle)}>
            <SelectTrigger className={SETTING_SELECT_TRIGGER} aria-label={t("settings2.navigationStyle")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {NAVIGATION_STYLES.map((style) => (
                <SelectItem key={style.id} value={style.id}>
                  {t(style.labelKey)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>

        <SettingRow
          className={rowClass}
          id="set-mrrandom"
          icon={Dices}
          title={t("settings2.mrRandom")}
        >
          <Select value={String(mrRandomCount)} onValueChange={(value) => setMrRandomCount(Number(value))}>
            <SelectTrigger className={SETTING_SELECT_TRIGGER} aria-label={t("settings2.mrRandom")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MR_RANDOM_COUNT_OPTIONS.map((count) => (
                <SelectItem key={count} value={String(count)}>
                  {String(count)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>

        <SettingRow
          className={rowClass}
          id="set-publish"
          icon={Send}
          title={t("settings2.publishButton")}
        >
          <Select value={publishStyle} onValueChange={(value) => setPublishStyle(value as PublishButtonStyle)}>
            <SelectTrigger
              className={cn(SETTING_SELECT_TRIGGER, "h-9")}
              aria-label={t("settings2.publishButton")}
            >
              <div className="flex min-w-0 items-center">
                <PublishButton style={publishStyle} preview />
              </div>
            </SelectTrigger>
            <SelectContent>
              {PUBLISH_BUTTON_STYLES.map((style) => (
                <SelectItem
                  key={style.id}
                  value={style.id}
                  textValue={t(PUBLISH_KEYS[style.id].label)}
                  className="py-2 pl-8 pr-3"
                >
                  <PublishButton style={style.id} preview />
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>
        <SettingRow
          className={rowClass}
          id="set-autoplay"
          icon={PlayCircle}
          title={t("settings.autoplayMedia")}
        >
          <Select value={autoplayMode} onValueChange={(value) => setAutoplayMode(value as typeof autoplayMode)}>
            <SelectTrigger className={SETTING_SELECT_TRIGGER} aria-label={t("settings.autoplayMedia")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {AUTOPLAY_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {t(option.labelKey)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>

        <SettingRow
          className={rowClass}
          id="set-stories-panel"
          icon={Rows3}
          title={t("settings2.storiesPanel")}
        >
          <Select
            value={storiesRailHidden ? "hide" : "show"}
            onValueChange={(value) => setStoriesRailHidden(value === "hide")}
          >
            <SelectTrigger className={SETTING_SELECT_TRIGGER} aria-label={t("settings2.storiesPanel")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="show">{t("settings2.storiesPanelShow")}</SelectItem>
              <SelectItem value="hide">{t("settings2.storiesPanelHide")}</SelectItem>
            </SelectContent>
          </Select>
        </SettingRow>

        <SettingRow
          className={rowClass}
          id="set-nickname-click"
          icon={MousePointerClick}
          title={t("settings2.nicknameClickBehavior")}
        >
          <Select
            value={nicknameClickBehavior}
            onValueChange={(value) => setNicknameClickBehavior(value as typeof nicknameClickBehavior)}
          >
            <SelectTrigger className={SETTING_SELECT_TRIGGER} aria-label={t("settings2.nicknameClickBehavior")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {NICKNAME_CLICK_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {t(option.labelKey)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>
    </SettingGroup>
  );
};
