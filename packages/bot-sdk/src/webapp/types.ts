/** Gomo6 WebApp API exposed by /webapp-sdk.js (Telegram-compatible subset). */

export interface WebAppThemeParams {
  bg_color?: string;
  text_color?: string;
  hint_color?: string;
  link_color?: string;
  button_color?: string;
  button_text_color?: string;
  secondary_bg_color?: string;
  header_bg_color?: string;
  bottom_bar_bg_color?: string;
  accent_text_color?: string;
  section_bg_color?: string;
  section_header_text_color?: string;
  subtitle_text_color?: string;
  destructive_text_color?: string;
  [key: string]: string | undefined;
}

export interface WebAppUser {
  id: string;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
  is_premium?: boolean;
  photo_url?: string;
}

export interface WebAppInitDataUnsafe {
  query_id?: string;
  user?: WebAppUser;
  receiver?: WebAppUser;
  chat?: Record<string, unknown>;
  chat_type?: string;
  chat_instance?: string;
  start_param?: string;
  auth_date?: number;
  exp?: number;
  aud?: string;
  jti?: string;
  bot_id?: string;
  bot_username?: string;
  hash?: string;
  [key: string]: unknown;
}

export type WebAppButtonKind = "main" | "secondary";

export interface WebAppButton {
  readonly isVisible: boolean;
  readonly isActive: boolean;
  readonly isProgressVisible: boolean;
  readonly text: string;
  readonly color: string;
  readonly textColor: string;
  setText(text: string): this;
  onClick(callback: () => void): this;
  offClick(callback: () => void): this;
  show(): this;
  hide(): this;
  enable(): this;
  disable(): this;
  showProgress(leaveActive?: boolean): this;
  hideProgress(): this;
  setParams(params: {
    text?: string;
    color?: string;
    text_color?: string;
    is_active?: boolean;
    is_visible?: boolean;
    is_progress_visible?: boolean;
  }): this;
}

export interface WebAppBackButton {
  readonly isVisible: boolean;
  show(): this;
  hide(): this;
  onClick(callback: () => void): this;
  offClick(callback: () => void): this;
}

export interface WebAppHapticFeedback {
  impactOccurred(style?: "light" | "medium" | "heavy" | "rigid" | "soft"): this;
  notificationOccurred(type?: "error" | "success" | "warning"): this;
  selectionChanged(): this;
}

export interface WebAppCloudStorage {
  setItem(key: string, value: string, callback?: (error: string | null, success: boolean) => void): void;
  getItem(key: string, callback: (error: string | null, value: string | null) => void): void;
  getItems(keys: string[], callback: (error: string | null, values: Record<string, string | null>) => void): void;
  removeItem(key: string, callback?: (error: string | null, success: boolean) => void): void;
  removeItems(keys: string[], callback?: (error: string | null, success: boolean) => void): void;
  getKeys(callback: (error: string | null, keys: string[]) => void): void;
}

export type InvoiceStatus = "paid" | "cancelled" | "failed" | string;

export interface WebAppSafeAreaInset {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export type WebAppPopupButtonType = "default" | "ok" | "close" | "destructive" | string;

export interface WebAppPopupButton {
  id?: string;
  type?: WebAppPopupButtonType;
  text?: string;
}

export interface WebAppPopupParams {
  title?: string;
  message: string;
  buttons?: WebAppPopupButton[];
}

export type DownloadFileStatus = "downloading" | "cancelled" | "failed" | string;

export interface WebAppEventMap {
  themeChanged: undefined;
  viewportChanged: {
    isStateStable?: boolean;
    isExpanded?: boolean;
    isFullscreen?: boolean;
    height?: number;
    width?: number;
    safeAreaInset?: WebAppSafeAreaInset;
    contentSafeAreaInset?: WebAppSafeAreaInset;
  };
  fullscreenChanged: { isFullscreen: boolean };
  initDataRefreshed: string;
  activated: undefined;
  deactivated: undefined;
  mainButtonClicked: undefined;
  secondaryButtonClicked: undefined;
  backButtonClicked: undefined;
  invoiceClosed: { url: string; status: InvoiceStatus };
  popupClosed: { button_id: string | null };
  [key: string]: unknown;
}

export interface WebApp {
  readonly __gomo6?: boolean;
  readonly initData: string;
  readonly initDataUnsafe: WebAppInitDataUnsafe;
  readonly version: string;
  readonly platform: string;
  readonly colorScheme: "light" | "dark";
  readonly themeParams: WebAppThemeParams;
  readonly isActive: boolean;
  readonly isExpanded: boolean;
  readonly viewportHeight: number;
  readonly viewportStableHeight: number;
  readonly headerColor: string;
  readonly backgroundColor: string;
  readonly bottomBarColor: string;
  readonly isClosingConfirmationEnabled: boolean;
  readonly isVerticalSwipesEnabled: boolean;
  readonly isFullscreen: boolean;
  readonly isOrientationLocked: boolean;
  readonly safeAreaInset: WebAppSafeAreaInset;
  readonly contentSafeAreaInset: WebAppSafeAreaInset;
  readonly MainButton: WebAppButton;
  readonly SecondaryButton: WebAppButton;
  readonly BackButton: WebAppBackButton;
  readonly HapticFeedback: WebAppHapticFeedback;
  readonly CloudStorage: WebAppCloudStorage;

  isVersionAtLeast(version: string): boolean;
  ready(): this;
  expand(): this;
  close(): this;
  requestFullscreen(): this;
  exitFullscreen(): this;
  lockOrientation(): this;
  unlockOrientation(): this;
  /** Gomo6 extension: re-issues fresh signed initData from the host. */
  refreshInitData(): Promise<string>;
  /** Sends data to the bot (max 4096 bytes); the host closes the Web App. */
  sendData(data: string): this;
  openLink(url: string, options?: { try_instant_view?: boolean }): this;
  openTelegramLink(url: string): this;
  /** Opens a Drops invoice: canonical `g6://drops?id=<payment_id>`. */
  openInvoice(url: string, callback?: (status: InvoiceStatus) => void): this;
  /** Gomo6 extension: opens the native Drops sheet for a payment_id. */
  openDropsPayment(paymentId: string, callback?: (status: InvoiceStatus) => void): this;
  switchInlineQuery(query: string): this;
  setHeaderColor(color: string): this;
  setBackgroundColor(color: string): this;
  setBottomBarColor(color: string): this;
  enableClosingConfirmation(): this;
  disableClosingConfirmation(): this;
  enableVerticalSwipes(): this;
  disableVerticalSwipes(): this;
  showAlert(message: string, callback?: () => void): this;
  showConfirm(message: string, callback?: (ok: boolean) => void): this;
  showPopup(params: WebAppPopupParams, callback?: (buttonId: string | null) => void): this;
  readTextFromClipboard(callback?: (text: string | null) => void): Promise<string | null>;
  downloadFile(
    params: { url: string; file_name?: string },
    callback?: (status: DownloadFileStatus) => void,
  ): Promise<DownloadFileStatus>;
  /** Gomo6 extension: opens the native share sheet (or copies the link). */
  shareToStory(mediaUrl: string, params?: { text?: string; title?: string }): this;
  onEvent<K extends keyof WebAppEventMap>(
    eventType: K,
    handler: (data: WebAppEventMap[K]) => void,
  ): this;
  onEvent(eventType: string, handler: (data: unknown) => void): this;
  offEvent(eventType: string, handler: (data: unknown) => void): this;
}

declare global {
  interface Window {
    Gomo6?: { WebApp?: WebApp };
    /** Legacy compatibility alias; use window.Gomo6.WebApp. */
    Telegram?: { WebApp?: WebApp };
  }
}
