import { useEffect, useState } from "react";
import {
  STORIES_RAIL_HIDDEN_EVENT,
  STORIES_RAIL_HIDDEN_KEY,
  getStoriesRailHidden,
} from "@/lib/storiesRailPref";

/** Live stories-rail visibility preference (localStorage + in-app broadcast). */
export const useStoriesRailHidden = (): boolean => {
  const [hidden, setHidden] = useState<boolean>(getStoriesRailHidden);

  useEffect(() => {
    const sync = () => setHidden(getStoriesRailHidden());
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORIES_RAIL_HIDDEN_KEY) sync();
    };
    window.addEventListener(STORIES_RAIL_HIDDEN_EVENT, sync);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(STORIES_RAIL_HIDDEN_EVENT, sync);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  return hidden;
};
