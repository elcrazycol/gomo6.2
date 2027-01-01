import type { WebApp } from "./types.js";

export type * from "./types.js";

type WebAppGlobal = typeof globalThis & {
  Telegram?: { WebApp?: WebApp };
  Gomo6?: { WebApp?: WebApp };
};

function activeWebApp(): WebApp | undefined {
  if (typeof globalThis === "undefined") return undefined;
  const g = globalThis as WebAppGlobal;
  return g.Gomo6?.WebApp ?? g.Telegram?.WebApp;
}

/** True when /webapp-sdk.js has initialised the Web App bridge on this page. */
export function hasWebApp(): boolean {
  return Boolean(activeWebApp());
}

/** Returns the active Web App bridge (throws outside a Web App page). */
export function getWebApp(): WebApp {
  const app = activeWebApp();
  if (!app) {
    throw new Error("WebApp SDK is not loaded: include <script src=\"/webapp-sdk.js\"></script> first");
  }
  return app;
}

/** Canonical URL of the browser SDK script for a Gomo6 origin. */
export function getWebAppSdkUrl(baseUrl = "https://gomo6.wtf"): string {
  return `${baseUrl.replace(/\/+$/, "")}/webapp-sdk.js`;
}
