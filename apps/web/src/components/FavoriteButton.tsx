import { motion, useReducedMotion } from "motion/react";
import { Bookmark } from "lucide-react";

import { favoriteKey, useFavoritesStore, type FavoriteItemType } from "@/stores/favoritesStore";
import { syncFavoriteNote } from "@/utils/favoriteNotes";
import { pressFeedback, springFor } from "@/lib/motion";
import { hapticSelect } from "@/lib/haptics";

interface FavoriteButtonProps {
  itemType: FavoriteItemType;
  itemId: string;
}

/**
 * Bookmark toggle for a post. It lives in the card's action row next to the
 * other actions (it used to float in the corner, revealed on hover, which hid
 * it from anyone who did not hover the card). Filled and accented when saved.
 */
export const FavoriteButton = ({ itemType, itemId }: FavoriteButtonProps) => {
  const isFavorited = useFavoritesStore((state) => state.ids.has(favoriteKey(itemType, itemId)));
  const toggle = useFavoritesStore((state) => state.toggle);
  const reduceMotion = useReducedMotion();

  return (
    <motion.button
      type="button"
      aria-label={isFavorited ? "Убрать из избранного" : "В избранное"}
      aria-pressed={isFavorited}
      title={isFavorited ? "Убрать из избранного" : "В избранное"}
      {...pressFeedback(reduceMotion, 0.9)}
      transition={springFor("snappy", reduceMotion)}
      onPointerDown={() => hapticSelect()}
      onClick={(event) => {
        event.stopPropagation();
        const wasFavorited = isFavorited;
        void toggle(itemType, itemId).then((nowFavorited) => {
          // A failed toggle rolls back to the pre-click state; skip note churn
          // so a failed add never deletes a note and a failed remove never
          // re-creates one (issue #509).
          if (nowFavorited === wasFavorited) return;
          void syncFavoriteNote({ itemType, itemId, nowFavorited });
        });
      }}
      className={`group/fav grid h-[30px] w-[30px] shrink-0 place-items-center rounded-full transition-colors ${
        isFavorited ? "text-primary" : "text-muted-foreground"
      }`}
    >
      {/* Saved → the bookmark snaps in with a tiny rotation; unsaved → rest. */}
      <motion.span
        key={isFavorited ? "saved" : "rest"}
        initial={isFavorited && !reduceMotion ? { scale: 0.4, rotate: -14 } : false}
        animate={{ scale: 1, rotate: 0 }}
        transition={springFor("bouncy", reduceMotion)}
        className={`inline-flex transition-colors ${
          isFavorited ? "text-primary" : "group-hover/fav:text-foreground"
        }`}
      >
        <Bookmark className={`h-[15px] w-[15px] ${isFavorited ? "fill-current" : ""}`} />
      </motion.span>
    </motion.button>
  );
};
