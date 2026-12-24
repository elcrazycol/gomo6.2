import { useSyncExternalStore } from "react";
import { wsService } from "@/services/websocket";

/**
 * Realtime link state for the messenger, in Telegram's vocabulary.
 *
 *  • `connected`  — the socket is live; the chat header shows the peer's real
 *    presence.
 *  • `connecting` — the socket dropped and is being re-established (or the
 *    first connection is still in flight). Telegram replaces the peer's status
 *    with "connecting…" and shows a small spinner in the chat list instead of
 *    pretending the conversation is online.
 *  • `offline`    — the OS reports no network. Distinct copy ("Нет сети"), so
 *    the reader knows the problem is not the app.
 *
 * The snapshot is a module-level string: `useSyncExternalStore` requires a
 * stable value between events, and every consumer (header, list footer) reads
 * the same one.
 */
export type MessengerConnectionStatus = "connected" | "connecting" | "offline";

let status: MessengerConnectionStatus = "connecting";
const listeners = new Set<() => void>();
let wired = false;

function computeStatus(): MessengerConnectionStatus {
  const socketState = (wsService as { connectionState?: string }).connectionState;
  if (socketState !== undefined) {
    // Explicit transport state: only the authenticated live socket counts as
    // connected. A single in-flight dial reads as "connecting"; repeated
    // failures (blocked WS / dead proxy) become "offline" so the UI doesn't
    // sit on «Соединение…» forever while REST polling keeps the chat alive.
    if (socketState === "connected") return "connected";
    if (socketState === "failed" || socketState === "closed") return "offline";
    const attempts = (wsService as { connectionAttempts?: number }).connectionAttempts ?? 0;
    if (socketState === "reconnecting" && attempts >= 2) return "offline";
  } else if (wsService.connected) {
    // Older/mocked transport without the explicit state field.
    return "connected";
  }
  if (typeof navigator !== "undefined" && navigator.onLine === false) return "offline";
  return "connecting";
}

function refresh(): void {
  const next = computeStatus();
  // Snapshot must change identity only when the value changes; mirror the
  // value into the module store so getSnapshot stays consistent.
  if (next === status) return;
  status = next;
  for (const listener of listeners) listener();
}

function ensureLiveConnection(): void {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  if (wsService.connected) return;
  if (typeof wsService.ensureConnected === "function") wsService.ensureConnected();
}

function wire(): void {
  if (wired) return;
  wired = true;
  wsService.on("connected", refresh);
  wsService.on("disconnected", refresh);
  if (typeof wsService.subscribeConnectionState === "function") {
    wsService.subscribeConnectionState(refresh);
  }
  if (typeof window !== "undefined") {
    window.addEventListener("online", () => {
      refresh();
      ensureLiveConnection();
    });
    window.addEventListener("offline", refresh);
  }
}

export function getMessengerConnectionStatus(): MessengerConnectionStatus {
  return status;
}

export function subscribeMessengerConnection(listener: () => void): () => void {
  wire();
  listeners.add(listener);
  // The socket may have come up (or died) between the seed and this
  // subscription.
  refresh();
  // Entering the messenger is an explicit request for live data: if the
  // socket gave up while the user was elsewhere, dial immediately instead of
  // waiting for the next focus/repair tick.
  ensureLiveConnection();
  return () => {
    listeners.delete(listener);
  };
}

export function useMessengerConnection(): MessengerConnectionStatus {
  return useSyncExternalStore(
    subscribeMessengerConnection,
    getMessengerConnectionStatus,
    getMessengerConnectionStatus,
  );
}
