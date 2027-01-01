import { useEffect, useMemo, useRef, useState } from "react";
import { getWebApp } from "./index.js";
import type { WebApp, WebAppInitDataUnsafe, WebAppThemeParams } from "./types.js";

/** The active WebApp bridge (memoized for the component lifetime). */
export function useWebApp(): WebApp {
  return useMemo(() => getWebApp(), []);
}

/** Parsed initDataUnsafe (trust only after server-side validateWebAppInitData). */
export function useWebAppInitData(): WebAppInitDataUnsafe {
  const webApp = useWebApp();
  return useMemo(() => webApp.initDataUnsafe, [webApp]);
}

/** Live Gomo6 theme params (updates on host `themeChanged` events). */
export function useWebAppTheme(): { themeParams: WebAppThemeParams; colorScheme: "light" | "dark" } {
  const webApp = useWebApp();
  const [state, setState] = useState(() => ({
    themeParams: webApp.themeParams,
    colorScheme: webApp.colorScheme,
  }));
  useEffect(() => {
    const sync = () => setState({ themeParams: webApp.themeParams, colorScheme: webApp.colorScheme });
    webApp.onEvent("themeChanged", sync);
    return () => { webApp.offEvent("themeChanged", sync); };
  }, [webApp]);
  return state;
}

export interface UseMainButtonOptions {
  text: string;
  visible?: boolean;
  active?: boolean;
  progress?: boolean;
  color?: string;
  textColor?: string;
  onClick?: () => void;
}

/** Declarative MainButton/SecondaryButton helper. */
export function useMainButton(options: UseMainButtonOptions, kind: "main" | "secondary" = "main"): void {
  const webApp = useWebApp();
  const button = kind === "main" ? webApp.MainButton : webApp.SecondaryButton;
  const onClickRef = useRef(options.onClick);
  onClickRef.current = options.onClick;
  useEffect(() => {
    const handler = () => onClickRef.current?.();
    button.onClick(handler);
    return () => {
      button.offClick(handler);
      button.hide();
    };
  }, [button]);
  useEffect(() => {
    button.setParams({
      text: options.text,
      is_visible: options.visible ?? true,
      is_active: options.active ?? true,
      is_progress_visible: options.progress ?? false,
      ...(options.color ? { color: options.color } : {}),
      ...(options.textColor ? { text_color: options.textColor } : {}),
    });
  }, [button, options.text, options.visible, options.active, options.progress, options.color, options.textColor]);
}

/** Declarative BackButton helper. */
export function useBackButton(options: { visible: boolean; onClick?: () => void }): void {
  const webApp = useWebApp();
  const button = webApp.BackButton;
  const onClickRef = useRef(options.onClick);
  onClickRef.current = options.onClick;
  useEffect(() => {
    const handler = () => onClickRef.current?.();
    button.onClick(handler);
    return () => { button.offClick(handler); };
  }, [button]);
  useEffect(() => {
    if (options.visible) button.show();
    else button.hide();
    return () => { button.hide(); };
  }, [button, options.visible]);
}
