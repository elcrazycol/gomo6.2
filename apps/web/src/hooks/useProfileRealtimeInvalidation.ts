import { useEffect } from "react";
import { wsService } from "@/services/websocket";
import { dispatchProfileCacheInvalidate } from "@/utils/profileCustomization";
import { invalidateProfileSummary } from "@/utils/profileSummaryLoader";

/**
 * Bridges the server's "profile_updated" broadcast into the local
 * `profile-cache:invalidate` event.
 *
 * The invalidate event is dispatched by whichever client performs a profile
 * edit, so it only ever reached that person's own browser — every other viewer
 * kept rendering the nickname, avatar and badge they had already cached. The
 * server now broadcasts the change (see Hub.PublishProfileUpdated), and
 * re-emitting it here means all the existing listeners do the right thing
 * without knowing where the event came from: the customization cache,
 * ProfileCacheContext, currentUserMeta, the API query cache, the feed/thread
 * query keys invalidated in AppLayout, and every mounted useProfileCustomization.
 */
export function useProfileRealtimeInvalidation(): void {
  useEffect(() => {
    // The feed room carries profile_updated / new_post / new_thread. App.tsx
    // only subscribed once at boot; after an auth teardown (wsService.disconnect
    // clears rooms) the next login would otherwise stay without these events
    // until a full page reload. Idempotent: subscribe() just records the room.
    wsService.subscribeToFeed();

    const offProfile = wsService.on("profile_updated", (message) => {
      // The server puts the changed user's id in the payload. Passing it
      // through scopes the invalidation to that profile, so a single client's
      // edit no longer forces every other client to refetch every cached
      // profile/badge it has mounted.
      const changedUserId = (message?.data as { user_id?: string } | undefined)?.user_id;
      dispatchProfileCacheInvalidate(changedUserId);
    });
    const offProgress = wsService.on("progress_updated", (message) => {
      // Pass XP/level changes immediately: the level circle left of the
      // nickname lives in the profile summary, so drop that user's entry (all
      // mounted badges refetch and repaint with the new level) without nuking
      // unrelated caches.
      const changedUserId = (message?.data as { user_id?: string } | undefined)?.user_id;
      if (changedUserId) invalidateProfileSummary(changedUserId);
      else dispatchProfileCacheInvalidate();
    });

    // Reconnect after a real outage: events sent while the socket was down
    // (profile edits, progress hints) were never delivered, so drop the caches
    // once the connection is back.
    let missedWhileDisconnected = false;
    const offDisconnected = wsService.on("disconnected", () => {
      missedWhileDisconnected = true;
    });
    const offConnected = wsService.on("connected", () => {
      if (!missedWhileDisconnected) return;
      missedWhileDisconnected = false;
      dispatchProfileCacheInvalidate();
    });

    return () => {
      offProfile();
      offProgress();
      offDisconnected();
      offConnected();
    };
  }, []);

  // Realtime has to actually be alive to deliver those events, and a dead socket
  // is silent: nothing retries once `disconnect()` has run (auth:expired) or once
  // the backoff gives up, so a viewer could sit on a stale nickname forever while
  // believing the connection was fine. Repair on the events that mean "the user
  // is back": tab became visible, window focused, network came back.
  useEffect(() => {
    const recover = () => {
      if (wsService.connected) return; // live socket: events arrived as they happened
      // We may have missed profile updates while the socket was down, and a
      // cached nickname never expires on its own in the meantime.
      dispatchProfileCacheInvalidate();
      wsService.subscribeToFeed();
      wsService.ensureConnected();
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") recover();
    };

    // A visible tab whose backoff has already given up gets no lifecycle event
    // ever again — a server restart or a rejected origin leaves it silently
    // dead until the page is reloaded (the phone lived through exactly that).
    // A slow tick is a no-op while the socket is alive and repairs it otherwise.
    const repairTimer = setInterval(recover, 45_000);

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", recover);
    window.addEventListener("online", recover);
    return () => {
      clearInterval(repairTimer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", recover);
      window.removeEventListener("online", recover);
    };
  }, []);
}
