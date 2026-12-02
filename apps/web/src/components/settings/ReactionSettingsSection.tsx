import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Heart, Plus } from "lucide-react";
import { useEmojiData, type EmojiData } from "@/contexts/EmojiDataContext";
import { EmojiInline } from "@/components/EmojiInline";
import { useReactionSettings } from "@/hooks/useReactionSettings";
import type { ReactionSettings } from "@/services/reactionsApi";
import { cn } from "@/lib/utils";

/**
 * Reaction preferences, Telegram-style: flat cards, a live preview of the
 * picker, circular emoji tiles — no boxed icon tiles, no heavy rounding, no
 * glass. The base reaction defaults to the original heart and can be replaced
 * by any of the viewer's custom emojis.
 */

interface Props {
  userId: string;
}

const MAX_QUICK = 3;

const Tile = ({
  selected,
  disabled,
  label,
  onClick,
  children,
}: {
  selected: boolean;
  disabled: boolean;
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) => (
  <button
    type="button"
    aria-label={label}
    aria-pressed={selected}
    title={label}
    disabled={disabled}
    onClick={onClick}
    className={cn(
      "relative grid h-11 w-11 place-items-center rounded-full transition-colors",
      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
      selected ? "bg-primary/16" : "hover:bg-foreground/[0.06]",
      "disabled:cursor-not-allowed disabled:opacity-35",
    )}
  >
    {children}
  </button>
);

const HeartGlyph = () => <Heart className="h-6 w-6 fill-current" strokeWidth={1.7} aria-hidden="true" />;

export const ReactionSettingsSection = ({ userId }: Props) => {
  const { t } = useTranslation();
  const { settings, save } = useReactionSettings(userId);
  const { subscribedPacks, ownedPacks } = useEmojiData();
  const [draft, setDraft] = useState<ReactionSettings>(settings);
  const [saving, setSaving] = useState(false);

  useEffect(() => setDraft(settings), [settings]);

  const available = useMemo(() => {
    const seen = new Set<string>();
    return [...subscribedPacks, ...ownedPacks]
      .flatMap((pack) => pack.emojis ?? [])
      .filter((emoji) => {
        if (seen.has(emoji.id)) return false;
        seen.add(emoji.id);
        return true;
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [ownedPacks, subscribedPacks]);

  const baseId = draft.base_custom_emoji_id || null;
  const baseEmoji = baseId ? available.find((emoji) => emoji.id === baseId) ?? null : null;
  const selected = draft.quick_custom_emoji_ids.filter((id) => id !== baseId);
  const selectedEmojis = selected
    .map((id) => available.find((emoji) => emoji.id === id))
    .filter((emoji): emoji is EmojiData => !!emoji);

  const commit = async (nextBaseId: string | null, nextQuick: string[]) => {
    const previous = draft;
    const next: ReactionSettings = {
      base_emoji: nextBaseId ? "" : "❤️",
      base_custom_emoji_id: nextBaseId ?? undefined,
      quick_custom_emoji_ids: nextQuick,
    };
    setDraft(next);
    setSaving(true);
    try {
      await save(next);
    } catch (error) {
      setDraft(previous);
      toast.error(error instanceof Error ? error.message : t("reactionSettings.saveError"));
    } finally {
      setSaving(false);
    }
  };

  const chooseBase = (emojiId: string | null) => {
    if (emojiId === baseId) return;
    // One emoji, one job: picking a custom base frees it from the quick row.
    void commit(emojiId, selected.filter((id) => id !== emojiId));
  };

  const toggleQuick = (emojiId: string) => {
    const exists = selected.includes(emojiId);
    if (!exists && selected.length >= MAX_QUICK) {
      toast.error(t("reactionSettings.quickFull"));
      return;
    }
    void commit(baseId, exists ? selected.filter((id) => id !== emojiId) : [...selected, emojiId]);
  };

  return (
    <div className="max-w-2xl space-y-5">
      <p className="max-w-md text-sm leading-6 text-muted-foreground">
        {t("reactionSettings.description")}
      </p>

      {/* Live preview of the picker pill — the same geometry as the real one. */}
      <div className="flex items-center gap-2">
        <div
          className="inline-flex items-center rounded-full border border-border/70 bg-background/85 p-1 shadow-[0_6px_18px_-12px_oklch(0_0_0/0.4)]"
          aria-hidden="true"
        >
          <span className="grid h-11 w-11 place-items-center rounded-full bg-primary/16 text-primary">
            {baseEmoji ? <EmojiInline emojiId={baseEmoji.id} size={24} /> : <HeartGlyph />}
          </span>
          {selectedEmojis.map((emoji) => (
            <span key={emoji.id} className="grid h-11 w-11 place-items-center rounded-full">
              <EmojiInline emojiId={emoji.id} size={24} />
            </span>
          ))}
          <span className="grid h-11 w-11 place-items-center rounded-full text-muted-foreground">
            <Plus className="h-5 w-5" strokeWidth={1.8} />
          </span>
        </div>
        <span className="text-xs text-muted-foreground">{t("reactionSettings.previewLabel")}</span>
      </div>

      <section className="overflow-hidden rounded-xl border border-border/70 bg-card/60">
        <div className="px-4 py-3">
          <h3 className="text-sm font-semibold">{t("reactionSettings.baseTitle")}</h3>
        </div>
        <div className="border-t border-border/60 px-4 py-4">
          <p className="mb-3 max-w-sm text-xs leading-5 text-muted-foreground">
            {t("reactionSettings.baseDescription")}
          </p>
          <div className="flex flex-wrap gap-1.5">
            <Tile
              selected={!baseId}
              disabled={saving}
              label={t("reactionSettings.baseHeart")}
              onClick={() => chooseBase(null)}
            >
              <span className="text-primary"><HeartGlyph /></span>
            </Tile>
            {available.map((emoji) => (
              <Tile
                key={emoji.id}
                selected={baseId === emoji.id}
                disabled={saving}
                label={t("reactionSettings.setBase", { name: emoji.name })}
                onClick={() => chooseBase(emoji.id)}
              >
                <EmojiInline emojiId={emoji.id} size={24} />
              </Tile>
            ))}
          </div>
          {available.length === 0 && (
            <p className="mt-3 text-xs text-muted-foreground">{t("reactionSettings.noCustomEmojiBase")}</p>
          )}
        </div>
      </section>

      <section className="overflow-hidden rounded-xl border border-border/70 bg-card/60">
        <div className="flex items-baseline justify-between gap-3 px-4 py-3">
          <h3 className="text-sm font-semibold">{t("reactionSettings.quickTitle")}</h3>
          <span className="text-xs tabular-nums text-muted-foreground">
            {t("reactionSettings.quickCount", { count: selected.length })}
          </span>
        </div>

        <div className="border-t border-border/60 px-4 py-4">
          <p className="mb-3 max-w-sm text-xs leading-5 text-muted-foreground">
            {t("reactionSettings.quickDescription")}
          </p>

          {available.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border/70 px-4 py-4">
              <p className="text-sm">{t("reactionSettings.noCustomEmoji")}</p>
              <Link
                to="/emojis"
                className="mt-1 inline-block text-sm font-medium text-primary hover:text-primary/80"
              >
                {t("reactionSettings.openEmojiPacks")}
              </Link>
            </div>
          ) : available.filter((emoji) => emoji.id !== baseId).length === 0 ? (
            <div className="rounded-lg border border-dashed border-border/70 px-4 py-4">
              <p className="text-sm">{t("reactionSettings.quickOnlyBase")}</p>
              <Link
                to="/emojis"
                className="mt-1 inline-block text-sm font-medium text-primary hover:text-primary/80"
              >
                {t("reactionSettings.openEmojiPacks")}
              </Link>
            </div>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {available.filter((emoji) => emoji.id !== baseId).map((emoji) => {
                const order = selected.indexOf(emoji.id) + 1;
                return (
                  <Tile
                    key={emoji.id}
                    selected={order > 0}
                    disabled={saving}
                    label={t(order > 0 ? "reactionSettings.removeQuick" : "reactionSettings.addQuick", { name: emoji.name })}
                    onClick={() => toggleQuick(emoji.id)}
                  >
                    <EmojiInline emojiId={emoji.id} size={24} />
                    {order > 0 && (
                      <span className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-primary px-0.5 text-[10px] font-semibold leading-none text-primary-foreground">
                        {order}
                      </span>
                    )}
                  </Tile>
                );
              })}
            </div>
          )}
        </div>

        {selected.length > 0 && (
          <div className="flex items-center justify-between gap-3 border-t border-border/60 px-4 py-2.5">
            <span className="text-xs text-muted-foreground">{t("reactionSettings.quickHint")}</span>
            <button
              type="button"
              onClick={() => void commit(baseId, [])}
              disabled={saving}
              className="text-xs font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
            >
              {t("reactionSettings.clearQuick")}
            </button>
          </div>
        )}
      </section>
    </div>
  );
};
