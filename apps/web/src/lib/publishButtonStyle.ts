import { useSyncExternalStore } from "react";

/**
 * Publish button style — user picks one in Settings → Appearance, and every
 * publish button across the app renders in that style.
 */

export type PublishButtonStyle = "gradient-pill" | "send-circle" | "text-link" | "neon-pill" | "icon-pill";

export const PUBLISH_BUTTON_STYLE_KEY = "publish-button-style";

export const PUBLISH_BUTTON_STYLES: { id: PublishButtonStyle; label: string; description: string }[] = [
  { id: "gradient-pill", label: "Пилюля с градиентом", description: "Сочный градиент и мягкое свечение, как в Telegram" },
  { id: "send-circle", label: "Круглая отправка", description: "Только иконка, на десктопе раскрывается в «Опубликовать»" },
  { id: "text-link", label: "Текст-ссылка", description: "Без фона — «Опубликовать →» с анимацией" },
  { id: "neon-pill", label: "Неоновая рамка", description: "Прозрачный фон с градиентной рамкой, загорается на наведении" },
  { id: "icon-pill", label: "Пилюля с иконкой", description: "Компактная заливка с иконкой и вдавливанием" },
];

export const getPublishButtonStyle = (): PublishButtonStyle => {
  try {
    const saved = window.localStorage.getItem(PUBLISH_BUTTON_STYLE_KEY);
    return PUBLISH_BUTTON_STYLES.some((s) => s.id === saved) ? (saved as PublishButtonStyle) : "gradient-pill";
  } catch {
    return "gradient-pill";
  }
};

export const PUBLISH_BUTTON_STYLE_EVENT = "gomo6:publish-button-style";

export const setPublishButtonStyle = (style: PublishButtonStyle): void => {
  try {
    window.localStorage.setItem(PUBLISH_BUTTON_STYLE_KEY, style);
  } catch {
    /* storage unavailable */
  }
  window.dispatchEvent(new CustomEvent(PUBLISH_BUTTON_STYLE_EVENT));
};

const subscribe = (onChange: () => void): (() => void) => {
  const onStorage = (event: StorageEvent) => {
    if (event.key === PUBLISH_BUTTON_STYLE_KEY) onChange();
  };
  window.addEventListener(PUBLISH_BUTTON_STYLE_EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(PUBLISH_BUTTON_STYLE_EVENT, onChange);
    window.removeEventListener("storage", onStorage);
  };
};

/** Live publish button style — updates everywhere the moment settings change. */
export const usePublishButtonStyle = (): PublishButtonStyle =>
  useSyncExternalStore(subscribe, getPublishButtonStyle, () => "gradient-pill");
