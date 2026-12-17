import { useSyncExternalStore } from "react";
import {
  getMobileKeyboardState,
  subscribeMobileKeyboard,
  type MobileKeyboardState,
} from "@/lib/mobileKeyboard";

// Consumers only switch UI on open/closed (disable swipe-back, choose the touch
// sheet, etc.). The geometric fields (inset/height/viewport) are consumed
// directly from the CSS variables / getMobileKeyboardState(), NOT by React:
// returning a fresh state object on every keyboard animation frame re-rendered
// the whole messenger shell 60× a second and made the chat list stutter.
let cachedSnapshot: MobileKeyboardState | null = null;

function getHookSnapshot(): MobileKeyboardState {
  const live = getMobileKeyboardState();
  if (
    !cachedSnapshot ||
    cachedSnapshot.isOpen !== live.isOpen ||
    cachedSnapshot.isTouch !== live.isTouch
  ) {
    cachedSnapshot = { ...live };
  }
  return cachedSnapshot;
}

export function useMobileKeyboard(): MobileKeyboardState {
  return useSyncExternalStore(
    subscribeMobileKeyboard,
    getHookSnapshot,
    getHookSnapshot,
  );
}
