import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { AppWindow, ArrowLeft, ExternalLink, Loader2, Maximize2, Minimize2, RefreshCw, X } from "lucide-react";
import { toast } from "sonner";
import { APPEARANCE_CHANGED_EVENT } from "@/theme/apply";
import { messengerApi } from "@/services/messengerApi";
import {
  BOT_DROPS_PAYMENT_RESULT_EVENT,
  openBotDropsPayment,
  type BotDropsPaymentResultDetail,
} from "@/utils/botDropsPayment";

export interface BotWebAppSession {
  conversationId: string;
  url: string;
  initData: string;
  buttonText?: string;
  botUsername?: string;
  botDisplayName?: string;
  startParam?: string;
}

interface Props {
  session: BotWebAppSession | null;
  onClose: () => void;
  /** Sends data to the bot; rejects on failure so the app stays open. */
  onSendData: (data: string, buttonText?: string) => Promise<void>;
  /** Handles internal Gomo6 links opened by the app via openTelegramLink. */
  onNavigate?: (to: string) => void;
}

interface WebAppButtonState {
  text: string;
  visible: boolean;
  active: boolean;
  progress: boolean;
  color?: string;
  textColor?: string;
}

const EMPTY_BUTTON: WebAppButtonState = {
  text: "",
  visible: false,
  active: true,
  progress: false,
};

const MAX_DATA_BYTES = 4096;
const WINDOW_STORAGE_PREFIX = "gomo6:webapp-window:v2:";
function windowStorageKey(botKey?: string): string {
  const safe = (botKey || "default").toLowerCase().replace(/[^a-z0-9_@.-]+/g, "_");
  return WINDOW_STORAGE_PREFIX + (safe || "default");
}
const MIN_WINDOW_WIDTH = 380;
const MIN_WINDOW_HEIGHT = 360;
const VIEWPORT_MARGIN = 8;
const DESKTOP_MEDIA = "(min-width: 720px) and (pointer: fine)";

function matchesDesktopViewport(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof window.matchMedia === "function") return window.matchMedia(DESKTOP_MEDIA).matches;
  return window.innerWidth >= 720;
}

interface WindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

type ResizeDir = "n" | "e" | "s" | "w" | "ne" | "nw" | "se" | "sw";
const RESIZE_DIRS: ResizeDir[] = ["n", "e", "s", "w", "ne", "nw", "se", "sw"];

function clampWindowRect(rect: WindowRect, vw: number, vh: number): WindowRect {
  const maxW = Math.max(MIN_WINDOW_WIDTH, vw - VIEWPORT_MARGIN * 2);
  const maxH = Math.max(MIN_WINDOW_HEIGHT, vh - VIEWPORT_MARGIN * 2);
  const width = Math.min(Math.max(rect.width, MIN_WINDOW_WIDTH), maxW);
  const height = Math.min(Math.max(rect.height, MIN_WINDOW_HEIGHT), maxH);
  return {
    width,
    height,
    x: Math.min(Math.max(rect.x, VIEWPORT_MARGIN), Math.max(VIEWPORT_MARGIN, vw - width - VIEWPORT_MARGIN)),
    y: Math.min(Math.max(rect.y, VIEWPORT_MARGIN), Math.max(VIEWPORT_MARGIN, vh - height - VIEWPORT_MARGIN)),
  };
}

// Web Apps are mobile-first UIs, so the desktop default is a portrait panel
// (roughly 448×780 — the proportions of a phone mini app), not a wide dialog.
const DEFAULT_WINDOW_WIDTH = 448;
const DEFAULT_WINDOW_ASPECT = 1.74;

function defaultWindowRect(vw: number, vh: number): WindowRect {
  const width = Math.min(DEFAULT_WINDOW_WIDTH, Math.max(MIN_WINDOW_WIDTH, vw - 64));
  const maxHeight = Math.max(MIN_WINDOW_HEIGHT, vh - 32);
  const height = Math.min(
    Math.max(MIN_WINDOW_HEIGHT, Math.round(width * DEFAULT_WINDOW_ASPECT)),
    maxHeight,
  );
  return {
    width,
    height,
    x: Math.max(VIEWPORT_MARGIN, Math.round((vw - width) / 2)),
    y: Math.max(VIEWPORT_MARGIN, Math.round((vh - height) / 2)),
  };
}

function readWindowRect(storageKey: string = windowStorageKey()): WindowRect {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 900;
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<WindowRect>;
      if (
        typeof parsed.x === "number" && typeof parsed.y === "number"
        && typeof parsed.width === "number" && typeof parsed.height === "number"
      ) {
        return clampWindowRect(parsed as WindowRect, vw, vh);
      }
    }
  } catch {
    // storage unavailable or corrupted — fall back to the centered default
  }
  return defaultWindowRect(vw, vh);
}

function resizeWindowRect(start: WindowRect, mode: ResizeDir, dx: number, dy: number, vw: number, vh: number): WindowRect {
  let { x, y, width, height } = start;
  const rightEdge = start.x + start.width;
  const bottomEdge = start.y + start.height;
  if (mode.includes("e")) {
    width = Math.min(Math.max(MIN_WINDOW_WIDTH, start.width + dx), Math.max(MIN_WINDOW_WIDTH, vw - start.x - VIEWPORT_MARGIN));
  }
  if (mode.includes("w")) {
    const maxWidth = Math.max(MIN_WINDOW_WIDTH, rightEdge - VIEWPORT_MARGIN);
    width = Math.min(Math.max(MIN_WINDOW_WIDTH, start.width - dx), maxWidth);
    x = rightEdge - width;
  }
  if (mode.includes("s")) {
    height = Math.min(Math.max(MIN_WINDOW_HEIGHT, start.height + dy), Math.max(MIN_WINDOW_HEIGHT, vh - start.y - VIEWPORT_MARGIN));
  }
  if (mode.includes("n")) {
    const maxHeight = Math.max(MIN_WINDOW_HEIGHT, bottomEdge - VIEWPORT_MARGIN);
    height = Math.min(Math.max(MIN_WINDOW_HEIGHT, start.height - dy), maxHeight);
    y = bottomEdge - height;
  }
  return { x, y, width, height };
}

function oklchToken(name: string, fallback: string): string {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return raw ? `oklch(${raw})` : fallback;
}

function toHex(color: string, fallback: string): string {
  // jsdom has no 2D canvas (and logs a not-implemented error on call); tests
  // only need deterministic fallbacks, real browsers do the oklch → sRGB probe.
  if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)) return fallback;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return fallback;
    ctx.fillStyle = fallback;
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
  } catch {
    return fallback;
  }
}

function readWebAppTheme(): { themeParams: Record<string, string>; colorScheme: "light" | "dark" } {
  const colorScheme: "light" | "dark" = document.documentElement.classList.contains("dark") ? "dark" : "light";
  const bg = toHex(oklchToken("--background", colorScheme === "dark" ? "#111111" : "#ffffff"), colorScheme === "dark" ? "#111111" : "#ffffff");
  const card = toHex(oklchToken("--card", bg), bg);
  const fg = toHex(oklchToken("--foreground", colorScheme === "dark" ? "#f5f5f5" : "#111111"), colorScheme === "dark" ? "#f5f5f5" : "#111111");
  const mutedFg = toHex(oklchToken("--muted-foreground", fg), fg);
  const primary = toHex(oklchToken("--primary", fg), fg);
  const primaryFg = toHex(oklchToken("--primary-foreground", bg), bg);
  const destructive = toHex(oklchToken("--destructive", "#e5484d"), "#e5484d");
  const themeParams: Record<string, string> = {
    bg_color: bg,
    secondary_bg_color: card,
    text_color: fg,
    hint_color: mutedFg,
    link_color: primary,
    button_color: primary,
    button_text_color: primaryFg,
    header_bg_color: card,
    bottom_bar_bg_color: card,
    section_bg_color: card,
    section_header_text_color: fg,
    subtitle_text_color: mutedFg,
    accent_text_color: primary,
    destructive_text_color: destructive,
  };
  return { themeParams, colorScheme };
}

function buildIframeSrc(session: BotWebAppSession, themeParams: Record<string, string>): string {
  const u = new URL(session.url);
  const hash = new URLSearchParams();
  hash.set("g6WebAppData", session.initData);
  hash.set("g6WebAppVersion", "6.0");
  hash.set("g6WebAppPlatform", "web");
  hash.set("g6WebAppThemeParams", JSON.stringify(themeParams));
  if (session.startParam) hash.set("g6WebAppStartParam", session.startParam);
  u.hash = hash.toString();
  return u.toString();
}

/** Canonical g6://drops?id=<payment_id> (legacy gomo6:// and drops://pay/<id>). */
function parseDropsPaymentId(raw: string): string {
  const trimmed = raw.trim();
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)) {
    return trimmed;
  }
  try {
    const u = new URL(trimmed);
    const protocol = u.protocol.toLowerCase();
    if ((protocol === "g6:" || protocol === "gomo6:") && u.hostname.toLowerCase() === "drops") {
      return (u.searchParams.get("id") || "").trim();
    }
    if (protocol === "drops:" && u.hostname.toLowerCase() === "pay") {
      return u.pathname.replace(/^\/+/, "").trim();
    }
  } catch {
    // not a URL
  }
  return "";
}

const TRUSTED_ORIGINS_KEY = "gomo6:webapp-trusted-origins:v1";

function originOf(rawURL: string): string {
  try {
    return new URL(rawURL).origin;
  } catch {
    return "";
  }
}

function readTrustedOrigins(): string[] {
  try {
    const raw = window.localStorage.getItem(TRUSTED_ORIGINS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === "string")
      : [];
  } catch {
    return [];
  }
}

function saveTrustedOrigin(origin: string): void {
  try {
    const current = readTrustedOrigins();
    if (current.includes(origin)) return;
    current.push(origin);
    window.localStorage.setItem(TRUSTED_ORIGINS_KEY, JSON.stringify(current.slice(-50)));
  } catch {
    // Storage can be unavailable in private browsing; the gate still works
    // for the current session via React state.
  }
}

function normalizeCssColor(value: unknown, themeParams: Record<string, string>): string | undefined {
  if (typeof value !== "string") return undefined;
  const raw = value.trim();
  if (raw === "bg_color" || raw === "secondary_bg_color") return themeParams[raw];
  if (/^#[0-9a-f]{3,8}$/i.test(raw)) return raw;
  if (/^(rgb|rgba|hsl|hsla|oklch)\([^;{}]{1,100}\)$/i.test(raw)) return raw;
  return undefined;
}

function extractColor(data: unknown, themeParams: Record<string, string>): string | undefined {
  if (typeof data === "string") return normalizeCssColor(data, themeParams);
  if (data && typeof data === "object") {
    const obj = data as Record<string, unknown>;
    return normalizeCssColor(obj.color, themeParams);
  }
  return undefined;
}

const ZERO_INSETS = { top: 0, bottom: 0, left: 0, right: 0 };

function readEnvInsets(): { top: number; bottom: number; left: number; right: number } {
  if (typeof document === "undefined" || !document.body) return ZERO_INSETS;
  try {
    const probe = document.createElement("div");
    probe.style.cssText = "position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);";
    document.body.appendChild(probe);
    const cs = getComputedStyle(probe);
    const insets = {
      top: parseFloat(cs.paddingTop) || 0,
      right: parseFloat(cs.paddingRight) || 0,
      bottom: parseFloat(cs.paddingBottom) || 0,
      left: parseFloat(cs.paddingLeft) || 0,
    };
    probe.remove();
    return insets;
  } catch {
    return ZERO_INSETS;
  }
}

function g6DeepLinkToPath(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const proto = u.protocol.toLowerCase();
  if (proto !== "g6:" && proto !== "gomo6:" && proto !== "tg:") return null;
  const host = (u.hostname || u.host || "").toLowerCase();
  const segs = u.pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
  if (host === "profile" || host === "user" || host === "resolve") {
    const value = segs[0] || u.searchParams.get("username") || u.searchParams.get("domain") || u.searchParams.get("id") || "";
    return value ? `/profile/${encodeURIComponent(value)}` : null;
  }
  if (host === "board" || host === "g" || host === "gomosub") {
    const slug = segs[0] || u.searchParams.get("slug") || "";
    if (!slug) return null;
    const threadIndex = segs.findIndex((part) => part === "thread" || part === "threads");
    const threadId = (threadIndex >= 0 ? segs[threadIndex + 1] : "") || u.searchParams.get("thread") || "";
    if (threadId) return `/g/${encodeURIComponent(slug)}/thread/${encodeURIComponent(threadId)}`;
    return `/g/${encodeURIComponent(slug)}`;
  }
  if (host === "thread") {
    const id = segs[0] || u.searchParams.get("id") || "";
    return id ? `/thread/${encodeURIComponent(id)}` : null;
  }
  if (host === "messages" || host === "chat") {
    const user = u.searchParams.get("user") || u.searchParams.get("id") || segs[0] || "";
    return user ? `/messages?user=${encodeURIComponent(user)}` : "/messages";
  }
  if (["feed", "search", "notifications", "settings", "wallet", "gift", "gomosubs"].includes(host)) {
    const rest = u.pathname === "/" ? "" : u.pathname;
    return `/${host}${rest}${u.search}`;
  }
  return null;
}

function resolveTelegramLink(raw: string): { kind: "internal"; to: string } | { kind: "external"; url: string } | null {
  const href = raw.trim();
  if (!href) return null;
  if (href.startsWith("/") && !href.startsWith("//")) return { kind: "internal", to: href };
  if (/^(g6|gomo6|tg):/i.test(href)) {
    const to = g6DeepLinkToPath(href);
    return to ? { kind: "internal", to } : null;
  }
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return null;
  }
  const proto = u.protocol.toLowerCase();
  if (proto !== "http:" && proto !== "https:") return null;
  const host = u.hostname.toLowerCase();
  if ((typeof window !== "undefined" && u.origin === window.location.origin)
    || host === "gomo6.wtf" || host === "www.gomo6.wtf") {
    return { kind: "internal", to: `${u.pathname}${u.search}${u.hash}` };
  }
  if (host === "t.me" || host === "telegram.me") {
    const first = u.pathname.split("/").filter(Boolean)[0];
    if (first && /^[A-Za-z0-9_]{3,}$/.test(first) && first !== "c" && first !== "joinchat") {
      return { kind: "internal", to: `/profile/${encodeURIComponent(first)}` };
    }
  }
  return { kind: "external", url: u.href };
}

interface HostDialogButton {
  id: string;
  text: string;
  type?: string;
}

interface HostDialogState {
  kind: "popup" | "confirm-close" | "domain-gate";
  requestId?: string;
  title?: string;
  message: string;
  buttons: HostDialogButton[];
}

function applyButtonEvent(prev: WebAppButtonState, data: unknown): WebAppButtonState {
  if (!data || typeof data !== "object") return prev;
  const d = data as Record<string, unknown>;
  const next = { ...prev };
  if (typeof d.text === "string") next.text = d.text;
  if (typeof d.is_visible === "boolean") next.visible = d.is_visible;
  if (typeof d.is_active === "boolean") next.active = d.is_active;
  if (typeof d.is_progress_visible === "boolean") next.progress = d.is_progress_visible;
  if (typeof d.color === "string") next.color = d.color;
  if (typeof d.text_color === "string") next.textColor = d.text_color;
  return next;
}

export function BotWebAppOverlay({ session, onClose, onSendData, onNavigate }: Props) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [theme, setTheme] = useState(readWebAppTheme);
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const [ready, setReady] = useState(false);
  const [sending, setSending] = useState(false);
  const [mainButton, setMainButton] = useState<WebAppButtonState>(EMPTY_BUTTON);
  const [secondaryButton, setSecondaryButton] = useState<WebAppButtonState>(EMPTY_BUTTON);
  const [backVisible, setBackVisible] = useState(false);
  const [headerColor, setHeaderColor] = useState("");
  const [backgroundColor, setBackgroundColor] = useState("");
  const [bottomBarColor, setBottomBarColor] = useState("");
  const [trustedOrigins, setTrustedOrigins] = useState<string[]>(() => readTrustedOrigins());
  const [hostDialog, setHostDialog] = useState<HostDialogState | null>(null);
  const hostDialogRef = useRef<HostDialogState | null>(null);
  hostDialogRef.current = hostDialog;
  const closingConfirmRef = useRef(false);
  const pendingInvoiceRef = useRef<{ url: string; paymentId: string } | null>(null);
  const firstThemeRef = useRef(true);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onSendDataRef = useRef(onSendData);
  onSendDataRef.current = onSendData;
  const onNavigateRef = useRef(onNavigate);
  onNavigateRef.current = onNavigate;
  const postToAppRef = useRef<((eventType: string, eventData?: unknown) => void) | null>(null);
  const [isDesktop, setIsDesktop] = useState<boolean>(matchesDesktopViewport);
  const [windowRect, setWindowRect] = useState<WindowRect>(() => readWindowRect());
  const [interaction, setInteraction] = useState<"move" | ResizeDir | null>(null);
  const [maximized, setMaximized] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [slowLoad, setSlowLoad] = useState(false);
  const [frameNonce, setFrameNonce] = useState(0);
  const frameWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const mq = typeof window.matchMedia === "function" ? window.matchMedia(DESKTOP_MEDIA) : null;
    const update = () => {
      setIsDesktop(mq ? mq.matches : matchesDesktopViewport());
      setWindowRect((prev) => clampWindowRect(prev, window.innerWidth, window.innerHeight));
    };
    update();
    if (mq?.addEventListener) mq.addEventListener("change", update);
    else if (mq?.addListener) mq.addListener(update);
    window.addEventListener("resize", update);
    return () => {
      if (mq?.removeEventListener) mq.removeEventListener("change", update);
      else if (mq?.removeListener) mq.removeListener(update);
      window.removeEventListener("resize", update);
    };
  }, []);

  useEffect(() => {
    if (!session || !isDesktop || maximized) return;
    try {
      window.localStorage.setItem(windowStorageKey(session.botUsername), JSON.stringify(windowRect));
    } catch {
      // ignore storage failures
    }
  }, [session?.botUsername, isDesktop, windowRect, maximized]);

  const beginInteraction = useCallback((mode: "move" | ResizeDir) => (event: ReactPointerEvent<HTMLElement>) => {
    if (!isDesktop || event.button !== 0) return;
    if (maximized) return;
    if (mode === "move" && (event.target as HTMLElement).closest("button")) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    const startRect = windowRect;
    setInteraction(mode);
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      setWindowRect(() => {
        if (mode === "move") {
          return clampWindowRect({ ...startRect, x: startRect.x + dx, y: startRect.y + dy }, vw, vh);
        }
        return resizeWindowRect(startRect, mode, dx, dy, vw, vh);
      });
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      setInteraction(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }, [isDesktop, windowRect, maximized]);

  const appOrigin = useMemo(() => {
    if (!session) return "";
    try {
      return new URL(session.url).origin;
    } catch {
      return "";
    }
  }, [session]);

  const iframeSrc = useMemo(
    () => (session ? buildIframeSrc(session, theme.themeParams) : ""),
    // Only the URL/initData/startParam should reload the frame, not live theme
    // changes (those are pushed over postMessage).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [session?.url, session?.initData, session?.startParam],
  );

  const requestClose = useCallback((force = false) => {
    if (!force && closingConfirmRef.current) {
      setHostDialog({
        kind: "confirm-close",
        title: "Закрыть Web App?",
        message: "Приложение может не сохранить введённые данные.",
        buttons: [
          { id: "cancel", text: "Отмена", type: "close" },
          { id: "ok", text: "Закрыть", type: "destructive" },
        ],
      });
      return;
    }
    onCloseRef.current();
  }, []);

  const closeHostDialog = useCallback((buttonId: string | null) => {
    const dialog = hostDialogRef.current;
    if (!dialog) return;
    setHostDialog(null);
    if (dialog.kind === "popup") {
      postToAppRef.current?.("popup_closed", {
        requestId: dialog.requestId ?? "",
        button_id: buttonId,
      });
    } else if (dialog.kind === "confirm-close") {
      if (buttonId === "ok") requestClose(true);
    } else if (dialog.kind === "domain-gate") {
      if (buttonId === "ok" && session) {
        const origin = originOf(session.url);
        if (origin) {
          saveTrustedOrigin(origin);
          setTrustedOrigins((prev) => (prev.includes(origin) ? prev : [...prev, origin]));
        }
      } else {
        requestClose(true);
      }
    }
  }, [requestClose, session]);

  const postToApp = useCallback((eventType: string, eventData?: unknown) => {
    const frame = iframeRef.current;
    if (!frame?.contentWindow) return;
    const targetOrigin = appOrigin && appOrigin !== "null" ? appOrigin : "*";
    try {
      frame.contentWindow.postMessage(JSON.stringify({ eventType, eventData }), targetOrigin);
    } catch {
      // A navigated/blocked frame is not fatal; it just misses host events.
    }
  }, [appOrigin]);
  postToAppRef.current = postToApp;

  // Live theme sync while the app is open (Gomo6 custom themes change at runtime).
  useEffect(() => {
    if (!session) return;
    const update = () => setTheme(readWebAppTheme());
    window.addEventListener(APPEARANCE_CHANGED_EVENT, update);
    return () => window.removeEventListener(APPEARANCE_CHANGED_EVENT, update);
  }, [session]);

  useEffect(() => {
    if (!session) return;
    if (firstThemeRef.current) {
      firstThemeRef.current = false;
      return;
    }
    postToApp("theme_changed", { themeParams: theme.themeParams, colorScheme: theme.colorScheme });
  }, [session, theme, postToApp]);

  useEffect(() => {
    if (!session) {
      firstThemeRef.current = true;
      setReady(false);
      setLoaded(false);
      setLoadFailed(false);
      setSlowLoad(false);
      setMainButton(EMPTY_BUTTON);
      setSecondaryButton(EMPTY_BUTTON);
      setBackVisible(false);
      setHeaderColor("");
      setBackgroundColor("");
      setBottomBarColor("");
      setHostDialog(null);
      closingConfirmRef.current = false;
      pendingInvoiceRef.current = null;
      setMaximized(false);
      return;
    }
    // New launch: restore geometry for THIS bot and reset frame lifecycle.
    setWindowRect(readWindowRect(windowStorageKey(session.botUsername)));
    setMaximized(false);
    setReady(false);
    setLoaded(false);
    setLoadFailed(false);
    setSlowLoad(false);
    setFrameNonce(0);
    setHeaderColor("");
    setBackgroundColor("");
    setBottomBarColor("");
    setHostDialog(null);
  }, [session]);

  const sendViewport = useCallback(() => {
    const wrap = frameWrapRef.current;
    if (!wrap) return;
    const insets = readEnvInsets();
    postToApp("viewport_changed", {
      height: wrap.clientHeight,
      width: wrap.clientWidth,
      isExpanded: maximized || !isDesktop,
      isFullscreen: maximized || !isDesktop,
      isStateStable: true,
      safeAreaInset: insets,
      contentSafeAreaInset: ZERO_INSETS,
    });
  }, [isDesktop, maximized, postToApp]);

  useEffect(() => {
    if (!session) return;
    const wrap = frameWrapRef.current;
    const notify = () => sendViewport();
    const raf = requestAnimationFrame(notify);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && wrap) {
      observer = new ResizeObserver(() => requestAnimationFrame(notify));
      observer.observe(wrap);
    }
    window.addEventListener("resize", notify);
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
      window.removeEventListener("resize", notify);
    };
  }, [session, postToApp, windowRect, maximized, isDesktop, sendViewport]);

  useEffect(() => {
    if (!session) return;
    postToApp("fullscreen_changed", { isFullscreen: maximized || !isDesktop });
  }, [session, maximized, isDesktop, postToApp]);

  useEffect(() => {
    if (!session) return;
    const onResult = (event: Event) => {
      const detail = (event as CustomEvent<BotDropsPaymentResultDetail>).detail;
      const pending = pendingInvoiceRef.current;
      if (!pending || !detail || detail.paymentId !== pending.paymentId) return;
      pendingInvoiceRef.current = null;
      postToApp("invoice_closed", {
        url: pending.url,
        status: detail.status || "cancelled",
      });
    };
    window.addEventListener(BOT_DROPS_PAYMENT_RESULT_EVENT, onResult);
    return () => window.removeEventListener(BOT_DROPS_PAYMENT_RESULT_EVENT, onResult);
  }, [session, postToApp]);

  useEffect(() => {
    if (!session) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      const dialog = hostDialogRef.current;
      if (dialog) {
        const closeButton = dialog.buttons.find((btn) => btn.type === "close" || btn.type === "destructive")
          ?? dialog.buttons[0];
        closeHostDialog(closeButton ? closeButton.id : null);
        return;
      }
      requestClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [session, requestClose, closeHostDialog]);

  useEffect(() => {
    if (!session) return;
    const readyFallback = window.setTimeout(() => {
      if (loaded) setReady(true);
    }, 2200);
    const slowTimer = window.setTimeout(() => setSlowLoad(true), 4000);
    const failTimer = window.setTimeout(() => {
      if (!loaded) setLoadFailed(true);
    }, 12000);
    return () => {
      window.clearTimeout(readyFallback);
      window.clearTimeout(slowTimer);
      window.clearTimeout(failTimer);
    };
  }, [session, iframeSrc, frameNonce, loaded]);

  const sendData = useCallback(async (raw: unknown) => {
    if (typeof raw !== "string") return;
    const bytes = new TextEncoder().encode(raw).length;
    if (bytes > MAX_DATA_BYTES) {
      toast.error("Данные Web App слишком большие (максимум 4096 байт)");
      return;
    }
    setSending(true);
    try {
      await onSendDataRef.current(raw, session?.buttonText);
      requestClose(true);
    } catch {
      // The parent surfaces the error; keep the app open so the user can retry.
    } finally {
      setSending(false);
    }
  }, [requestClose, session?.buttonText]);

  useEffect(() => {
    if (!session) return;
    const onMessage = (event: MessageEvent) => {
      const frame = iframeRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      if (appOrigin && event.origin !== appOrigin) return;
      let payload: Record<string, unknown> | null = null;
      if (typeof event.data === "string") {
        try {
          payload = JSON.parse(event.data) as Record<string, unknown>;
        } catch {
          return;
        }
      } else if (event.data && typeof event.data === "object") {
        payload = event.data as Record<string, unknown>;
      }
      if (!payload) return;
      const eventType = typeof payload.eventType === "string" ? payload.eventType : "";
      const eventData = payload.eventData;
      switch (eventType) {
        case "web_app_ready":
          setReady(true);
          sendViewport();
          break;
        case "web_app_expand":
          setReady(true);
          setMaximized(true);
          break;
        case "web_app_request_fullscreen":
          setMaximized(true);
          postToApp("fullscreen_changed", { isFullscreen: true });
          break;
        case "web_app_exit_fullscreen":
          setMaximized(false);
          postToApp("fullscreen_changed", { isFullscreen: isDesktop ? false : true });
          break;
        case "web_app_close":
          requestClose();
          break;
        case "web_app_show_popup": {
          const request = eventData && typeof eventData === "object"
            ? eventData as Record<string, unknown>
            : {};
          const rawButtons = Array.isArray(request.buttons) ? request.buttons : [];
          const buttons: HostDialogButton[] = rawButtons.slice(0, 12).map((raw, index) => {
            const btn = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
            const type = typeof btn.type === "string" ? btn.type : "default";
            return {
              id: typeof btn.id === "string" ? btn.id : String(btn.id ?? index),
              text: typeof btn.text === "string" && btn.text.trim() ? btn.text.trim().slice(0, 64) : "ОК",
              type,
            };
          });
          if (buttons.length === 0) buttons.push({ id: "ok", text: "ОК", type: "ok" });
          setHostDialog({
            kind: "popup",
            requestId: typeof request.requestId === "string" ? request.requestId : undefined,
            title: typeof request.title === "string" ? request.title.slice(0, 160) : "",
            message: typeof request.message === "string" ? request.message.slice(0, 4000) : "",
            buttons,
          });
          break;
        }
        case "web_app_set_header_color": {
          const color = extractColor(eventData, themeRef.current.themeParams);
          if (color) setHeaderColor(color);
          break;
        }
        case "web_app_set_background_color": {
          const color = extractColor(eventData, themeRef.current.themeParams);
          if (color) setBackgroundColor(color);
          break;
        }
        case "web_app_set_bottom_bar_color": {
          const color = extractColor(eventData, themeRef.current.themeParams);
          if (color) setBottomBarColor(color);
          break;
        }
        case "web_app_refresh_init_data": {
          if (!eventData || typeof eventData !== "object") break;
          const requestId = (eventData as Record<string, unknown>).requestId;
          if (typeof requestId !== "string" || !requestId) break;
          void messengerApi.refreshBotWebApp(session.conversationId, session.url)
            .then((res) => {
              postToApp("init_data_refreshed", { requestId, initData: res.init_data });
            })
            .catch((err: unknown) => {
              postToApp("init_data_refreshed", {
                requestId,
                error: err instanceof Error ? err.message : "initData refresh failed",
              });
            });
          break;
        }
        case "web_app_read_text_from_clipboard": {
          if (!eventData || typeof eventData !== "object") break;
          const requestId = (eventData as Record<string, unknown>).requestId;
          if (typeof requestId !== "string" || !requestId) break;
          if (!navigator.clipboard?.readText) {
            postToApp("clipboard_text_received", { requestId, error: "Clipboard is unavailable" });
            break;
          }
          void navigator.clipboard.readText()
            .then((text) => postToApp("clipboard_text_received", { requestId, text }))
            .catch((err: unknown) => {
              postToApp("clipboard_text_received", {
                requestId,
                error: err instanceof Error ? err.message : "Clipboard is unavailable",
              });
            });
          break;
        }
        case "web_app_download_file": {
          if (!eventData || typeof eventData !== "object") break;
          const req = eventData as Record<string, unknown>;
          const requestId = typeof req.requestId === "string" ? req.requestId : "";
          if (!requestId) break;
          const url = typeof req.url === "string" ? req.url.trim() : "";
          const fileName = typeof req.file_name === "string" ? req.file_name.trim().slice(0, 128) : "";
          if (!/^https?:\/\//i.test(url)) {
            postToApp("download_file_result", { requestId, status: "failed" });
            break;
          }
          try {
            const link = document.createElement("a");
            link.href = url;
            if (fileName) link.download = fileName;
            link.target = "_blank";
            link.rel = "noopener,noreferrer";
            document.body.appendChild(link);
            link.click();
            link.remove();
            postToApp("download_file_result", { requestId, status: "downloading" });
          } catch {
            postToApp("download_file_result", { requestId, status: "failed" });
          }
          break;
        }
        case "web_app_share_to_story": {
          const req = eventData && typeof eventData === "object" ? eventData as Record<string, unknown> : {};
          const url = typeof req.url === "string" ? req.url.trim() : "";
          if (!/^https?:\/\//i.test(url)) break;
          const params = req.params && typeof req.params === "object" ? req.params as Record<string, unknown> : {};
          const text = typeof params.text === "string" ? params.text.slice(0, 500) : "";
          if (typeof navigator.share === "function") {
            void navigator.share({ url, text, title: typeof params.title === "string" ? params.title : undefined }).catch(() => undefined);
          } else if (navigator.clipboard?.writeText) {
            void navigator.clipboard.writeText(url)
              .then(() => toast.success("Ссылка скопирована"))
              .catch(() => undefined);
          } else {
            toast.error("Не удалось поделиться ссылкой");
          }
          break;
        }
        case "web_app_data_send": {
          const data = eventData && typeof eventData === "object"
            ? (eventData as Record<string, unknown>).data
            : undefined;
          void sendData(data);
          break;
        }
        case "web_app_setup_main_button":
          setMainButton((prev) => applyButtonEvent(prev, eventData));
          break;
        case "web_app_setup_secondary_button":
          setSecondaryButton((prev) => applyButtonEvent(prev, eventData));
          break;
        case "web_app_setup_back_button": {
          if (eventData && typeof eventData === "object") {
            const visible = (eventData as Record<string, unknown>).is_visible;
            if (typeof visible === "boolean") setBackVisible(visible);
          }
          break;
        }
        case "web_app_enable_closing_confirmation":
          closingConfirmRef.current = true;
          break;
        case "web_app_disable_closing_confirmation":
          closingConfirmRef.current = false;
          break;
        case "web_app_request_theme":
          postToApp("theme_changed", { themeParams: themeRef.current.themeParams, colorScheme: themeRef.current.colorScheme });
          break;
        case "web_app_request_viewport": {
          const insets = readEnvInsets();
          postToApp("viewport_changed", {
            height: frame.clientHeight,
            width: frame.clientWidth,
            isExpanded: maximized || !isDesktop,
            isFullscreen: maximized || !isDesktop,
            isStateStable: true,
            safeAreaInset: insets,
            contentSafeAreaInset: ZERO_INSETS,
          });
          break;
        }
        case "web_app_cloud_storage": {
          if (!eventData || typeof eventData !== "object") break;
          const request = eventData as Record<string, unknown>;
          const requestId = typeof request.requestId === "string" ? request.requestId : "";
          if (!requestId) break;
          const op = typeof request.op === "string" ? request.op : "";
          void messengerApi.webAppStorage(session.conversationId, {
            op,
            key: typeof request.key === "string" ? request.key : undefined,
            keys: Array.isArray(request.keys) ? request.keys.filter((k): k is string => typeof k === "string") : undefined,
            value: typeof request.value === "string" ? request.value : undefined,
          }).then((result) => {
            postToApp("cloud_storage_result", { requestId, result });
          }).catch((err: unknown) => {
            postToApp("cloud_storage_result", {
              requestId,
              error: err instanceof Error ? err.message : "CloudStorage request failed",
            });
          });
          break;
        }
        case "web_app_open_invoice": {
          const rawUrl = eventData && typeof eventData === "object"
            ? (eventData as Record<string, unknown>).url
            : undefined;
          const url = typeof rawUrl === "string" ? rawUrl.trim() : "";
          const paymentId = parseDropsPaymentId(url);
          if (!paymentId) {
            postToApp("invoice_closed", { url, status: "failed" });
            break;
          }
          pendingInvoiceRef.current = { url, paymentId };
          openBotDropsPayment(paymentId);
          break;
        }
        case "web_app_open_link": {
          const url = eventData && typeof eventData === "object" ? (eventData as Record<string, unknown>).url : undefined;
          if (typeof url === "string" && /^https?:\/\//i.test(url)) {
            window.open(url, "_blank", "noopener,noreferrer");
          }
          break;
        }
        case "web_app_open_telegram_link": {
          const url = eventData && typeof eventData === "object" ? (eventData as Record<string, unknown>).url : undefined;
          if (typeof url !== "string") break;
          const resolved = resolveTelegramLink(url);
          if (!resolved) break;
          if (resolved.kind === "internal") {
            if (onNavigateRef.current) {
              onNavigateRef.current(resolved.to);
            } else {
              window.location.assign(resolved.to);
            }
          } else {
            window.open(resolved.url, "_blank", "noopener,noreferrer");
          }
          break;
        }
        default:
          break;
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [session, appOrigin, postToApp, requestClose, sendData, sendViewport, isDesktop, maximized]);

  if (!session) return null;

  const sessionOrigin = originOf(session.url);
  const needsDomainApproval = Boolean(sessionOrigin && !trustedOrigins.includes(sessionOrigin));

  let host = session.url;
  try {
    host = new URL(session.url).host;
  } catch {
    // keep raw url
  }
  const botHandle = session.botUsername ? `@${session.botUsername}` : "";
  const title = botHandle
    ? (session.botDisplayName && session.botDisplayName !== session.botUsername
      ? `${session.botDisplayName} · ${botHandle}`
      : botHandle)
    : (session.botDisplayName || "Web App");

  const overlay = (
    <div
      className={`bot-webapp-overlay ${isDesktop ? "is-desktop" : "is-mobile"}${interaction ? " is-interacting" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={`Web App ${title}`}
      data-testid="bot-webapp-overlay"
    >
      <div
        className={`bot-webapp-shell${maximized ? " is-maximized" : ""}`}
        style={isDesktop ? (maximized ? {
          left: 0,
          top: 0,
          width: "100vw",
          height: "100dvh",
        } : {
          left: windowRect.x,
          top: windowRect.y,
          width: windowRect.width,
          height: windowRect.height,
        }) : undefined}
      >
        <header
          className="bot-webapp-header"
          style={headerColor ? { backgroundColor: headerColor } : undefined}
          onPointerDown={isDesktop ? beginInteraction("move") : undefined}
          onDoubleClick={isDesktop ? (event) => {
            if ((event.target as HTMLElement).closest("button")) return;
            setMaximized((v) => !v);
          } : undefined}
        >
          <div className="bot-webapp-header-left">
            {backVisible && (
              <button
                type="button"
                className="bot-webapp-icon-btn"
                aria-label="Назад в приложении"
                title="Назад"
                onClick={() => postToApp("back_button_pressed")}
              >
                <ArrowLeft size={18} />
              </button>
            )}
            <div className="bot-webapp-title-wrap">
              <div className="bot-webapp-title">
                <AppWindow size={14} aria-hidden="true" />
                <span>{title}</span>
              </div>
              <div className="bot-webapp-domain" title={session.url}>{host}</div>
            </div>
          </div>
          <div className="bot-webapp-header-actions">
            <button
              type="button"
              className="bot-webapp-icon-btn"
              aria-label="Открыть Web App в новой вкладке"
              title="Открыть в новой вкладке"
              onClick={() => window.open(iframeSrc, "_blank", "noopener,noreferrer")}
            >
              <ExternalLink size={16} />
            </button>
            {isDesktop && (
              <button
                type="button"
                className="bot-webapp-icon-btn"
                aria-label={maximized ? "Свернуть окно" : "Развернуть окно"}
                title={maximized ? "Свернуть" : "Развернуть"}
                onClick={() => setMaximized((v) => !v)}
              >
                {maximized ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
              </button>
            )}
            <button
              type="button"
              className="bot-webapp-icon-btn bot-webapp-close"
              aria-label="Закрыть Web App"
              title="Закрыть"
              onClick={() => requestClose()}
            >
              <X size={18} />
            </button>
          </div>
        </header>
        <div
          className="bot-webapp-frame-wrap"
          ref={frameWrapRef}
          style={backgroundColor ? { backgroundColor } : undefined}
        >
          {!needsDomainApproval && (
            <iframe
              key={`${session.url}-${frameNonce}`}
              ref={iframeRef}
              className="bot-webapp-frame"
              src={iframeSrc}
              title={`${title} — Web App`}
              sandbox="allow-scripts allow-forms allow-same-origin allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads"
              allow="clipboard-write; clipboard-read"
              referrerPolicy="no-referrer"
              onLoad={() => {
                setLoaded(true);
                setLoadFailed(false);
                // Hide the placeholder shortly after load even if the app forgot
                // to call Gomo6.WebApp.ready().
                window.setTimeout(() => setReady(true), 300);
              }}
            />
          )}
          {!needsDomainApproval && !ready && !loadFailed && (
            <div className="bot-webapp-loading" aria-live="polite">
              <Loader2 size={22} className="bot-webapp-spinner" aria-hidden="true" />
              <span>{slowLoad ? "Загрузка занимает дольше обычного…" : "Загрузка Web App…"}</span>
              {slowLoad && (
                <button
                  type="button"
                  className="bot-webapp-error-link"
                  onClick={() => window.open(iframeSrc, "_blank", "noopener,noreferrer")}
                >
                  Открыть в новой вкладке
                </button>
              )}
            </div>
          )}
          {!needsDomainApproval && loadFailed && (
            <div className="bot-webapp-error" role="alert">
              <div className="bot-webapp-error-card">
                <strong>Не удалось открыть Web App</strong>
                <p>
                  Возможно, сайт запрещает встраивание в iframe
                  (<code>X-Frame-Options</code> / <code>frame-ancestors</code>) или
                  недоступен.
                </p>
                <div className="bot-webapp-error-actions">
                  <button
                    type="button"
                    className="bot-webapp-error-btn is-primary"
                    onClick={() => {
                      setLoadFailed(false);
                      setLoaded(false);
                      setReady(false);
                      setSlowLoad(false);
                      setFrameNonce((n) => n + 1);
                    }}
                  >
                    <RefreshCw size={14} aria-hidden="true" /> Повторить
                  </button>
                  <button
                    type="button"
                    className="bot-webapp-error-btn"
                    onClick={() => window.open(iframeSrc, "_blank", "noopener,noreferrer")}
                  >
                    <ExternalLink size={14} aria-hidden="true" /> В новой вкладке
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
        {(mainButton.visible || secondaryButton.visible) && (
          <footer
            className="bot-webapp-bottom-bar"
            style={bottomBarColor ? { backgroundColor: bottomBarColor } : undefined}
          >
            {secondaryButton.visible && (
              <button
                type="button"
                className="bot-webapp-bottom-btn is-secondary"
                disabled={!secondaryButton.active || sending}
                style={{ color: secondaryButton.textColor || undefined }}
                onClick={() => postToApp("secondary_button_pressed")}
              >
                {secondaryButton.progress ? <Loader2 size={15} className="bot-webapp-spinner" /> : null}
                {secondaryButton.text}
              </button>
            )}
            {mainButton.visible && (
              <button
                type="button"
                className="bot-webapp-bottom-btn is-main"
                disabled={!mainButton.active || sending}
                style={{
                  background: mainButton.color || undefined,
                  color: mainButton.textColor || undefined,
                }}
                onClick={() => postToApp("main_button_pressed")}
              >
                {mainButton.progress || sending ? <Loader2 size={15} className="bot-webapp-spinner" /> : null}
                {mainButton.text}
              </button>
            )}
          </footer>
        )}
        {isDesktop && !maximized && RESIZE_DIRS.map((dir) => (
          <div
            key={dir}
            className={`bot-webapp-resize is-${dir}`}
            aria-hidden="true"
            onPointerDown={beginInteraction(dir)}
          />
        ))}
      </div>
      {hostDialog && (
        <div
          className="bot-webapp-dialog-backdrop"
          onClick={() => {
            const fallback = hostDialog.buttons.find((btn) => btn.type === "close" || btn.type === "destructive")
              ?? hostDialog.buttons[hostDialog.buttons.length - 1];
            closeHostDialog(fallback ? fallback.id : null);
          }}
        >
          <div
            className="bot-webapp-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={hostDialog.title || "Web App"}
            onClick={(event) => event.stopPropagation()}
          >
            {hostDialog.title && <div className="bot-webapp-dialog-title">{hostDialog.title}</div>}
            {hostDialog.message && <div className="bot-webapp-dialog-message">{hostDialog.message}</div>}
            <div className="bot-webapp-dialog-actions">
              {hostDialog.buttons.map((btn) => (
                <button
                  key={btn.id}
                  type="button"
                  className={`bot-webapp-dialog-btn is-${btn.type || "default"}`}
                  onClick={() => closeHostDialog(btn.id)}
                >
                  {btn.text}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
      {needsDomainApproval && !hostDialog && (
        <div className="bot-webapp-dialog-backdrop">
          <div
            className="bot-webapp-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Открыть внешний сайт?"
          >
            <div className="bot-webapp-dialog-title">Открыть внешний сайт?</div>
            <div className="bot-webapp-dialog-message">
              {botHandle ? `Бот ${botHandle} хочет открыть ` : "Приложение хочет открыть "}
              <strong>{sessionOrigin}</strong>. Открывайте только если доверяете этому домену.
            </div>
            <div className="bot-webapp-dialog-actions">
              <button
                type="button"
                className="bot-webapp-dialog-btn is-ok"
                onClick={() => {
                  if (sessionOrigin) {
                    saveTrustedOrigin(sessionOrigin);
                    setTrustedOrigins((prev) => (prev.includes(sessionOrigin) ? prev : [...prev, sessionOrigin]));
                  }
                }}
              >
                Продолжить
              </button>
              <button
                type="button"
                className="bot-webapp-dialog-btn is-close"
                onClick={() => requestClose(true)}
              >
                Отмена
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
  if (typeof document === "undefined") return overlay;
  return createPortal(overlay, document.body);
}
