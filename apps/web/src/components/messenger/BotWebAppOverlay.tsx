import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppWindow, ArrowLeft, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { APPEARANCE_CHANGED_EVENT } from "@/theme/apply";

export interface BotWebAppSession {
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

function oklchToken(name: string, fallback: string): string {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return raw ? `oklch(${raw})` : fallback;
}

function toHex(color: string, fallback: string): string {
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

export function readWebAppTheme(): { themeParams: Record<string, string>; colorScheme: "light" | "dark" } {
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
  hash.set("tgWebAppData", session.initData);
  hash.set("tgWebAppVersion", "6.0");
  hash.set("tgWebAppPlatform", "web");
  hash.set("tgWebAppThemeParams", JSON.stringify(themeParams));
  if (session.startParam) hash.set("tgWebAppStartParam", session.startParam);
  u.hash = hash.toString();
  return u.toString();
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

export function BotWebAppOverlay({ session, onClose, onSendData }: Props) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [theme, setTheme] = useState(readWebAppTheme);
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const [ready, setReady] = useState(false);
  const [sending, setSending] = useState(false);
  const [mainButton, setMainButton] = useState<WebAppButtonState>(EMPTY_BUTTON);
  const [secondaryButton, setSecondaryButton] = useState<WebAppButtonState>(EMPTY_BUTTON);
  const [backVisible, setBackVisible] = useState(false);
  const closingConfirmRef = useRef(false);
  const firstThemeRef = useRef(true);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onSendDataRef = useRef(onSendData);
  onSendDataRef.current = onSendData;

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
      const ok = typeof window !== "undefined" ? window.confirm("Закрыть Web App?") : true;
      if (!ok) return;
    }
    onCloseRef.current();
  }, []);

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
      setMainButton(EMPTY_BUTTON);
      setSecondaryButton(EMPTY_BUTTON);
      setBackVisible(false);
      closingConfirmRef.current = false;
    }
  }, [session]);

  useEffect(() => {
    if (!session) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        requestClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [session, requestClose]);

  useEffect(() => {
    if (!session) return;
    const fallback = window.setTimeout(() => setReady(true), 6000);
    return () => window.clearTimeout(fallback);
  }, [session, iframeSrc]);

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
          break;
        case "web_app_expand":
          setReady(true);
          break;
        case "web_app_close":
          requestClose();
          break;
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
        case "web_app_request_viewport":
          postToApp("viewport_changed", {
            height: frame.clientHeight,
            isExpanded: true,
            isStateStable: true,
          });
          break;
        case "web_app_open_link": {
          const url = eventData && typeof eventData === "object" ? (eventData as Record<string, unknown>).url : undefined;
          if (typeof url === "string" && /^https?:\/\//i.test(url)) {
            window.open(url, "_blank", "noopener,noreferrer");
          }
          break;
        }
        case "web_app_open_telegram_link": {
          const url = eventData && typeof eventData === "object" ? (eventData as Record<string, unknown>).url : undefined;
          if (typeof url === "string" && url.startsWith("/") && !url.startsWith("//")) {
            window.open(url, "_blank", "noopener,noreferrer");
          }
          break;
        }
        default:
          break;
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [session, appOrigin, postToApp, requestClose, sendData]);

  if (!session) return null;

  let host = session.url;
  try {
    host = new URL(session.url).host;
  } catch {
    // keep raw url
  }
  const title = session.botDisplayName || (session.botUsername ? `@${session.botUsername}` : "Web App");

  return (
    <div
      className="bot-webapp-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`Web App ${title}`}
      data-testid="bot-webapp-overlay"
    >
      <div className="bot-webapp-shell">
        <header className="bot-webapp-header">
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
          <button
            type="button"
            className="bot-webapp-icon-btn bot-webapp-close"
            aria-label="Закрыть Web App"
            title="Закрыть"
            onClick={() => requestClose()}
          >
            <X size={18} />
          </button>
        </header>
        <div className="bot-webapp-frame-wrap">
          <iframe
            ref={iframeRef}
            className="bot-webapp-frame"
            src={iframeSrc}
            title={`${title} — Web App`}
            sandbox="allow-scripts allow-forms allow-same-origin allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads"
            allow="clipboard-write; clipboard-read"
            referrerPolicy="no-referrer"
            onLoad={() => {
              // Give the app time to send `ready`; avoid hiding its loading UI too early.
              window.setTimeout(() => setReady((r) => r), 0);
            }}
          />
          {!ready && (
            <div className="bot-webapp-loading" aria-live="polite">
              <Loader2 size={22} className="bot-webapp-spinner" aria-hidden="true" />
              <span>Загрузка Web App…</span>
            </div>
          )}
        </div>
        {(mainButton.visible || secondaryButton.visible) && (
          <footer className="bot-webapp-bottom-bar">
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
      </div>
    </div>
  );
}
