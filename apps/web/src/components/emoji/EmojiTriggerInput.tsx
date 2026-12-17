import { useState } from 'react';
import { X } from 'lucide-react';
import { normalizeEmojiTriggers } from '@/utils/emojiGraphemes';

interface EmojiTriggerInputProps {
  value: string[];
  onChange: (value: string[]) => void;
  disabled?: boolean;
}

/**
 * Optional Unicode-emoji trigger editor. Pasting or picking an emoji adds it
 * immediately as a chip; plain text stays in the draft until Enter/blur, so a
 * mobile emoji keyboard feels one-tap while desktop typing still works.
 */
export function EmojiTriggerInput({ value, onChange, disabled }: EmojiTriggerInputProps) {
  const [draft, setDraft] = useState('');

  const addTriggers = (raw: string) => {
    const normalized = normalizeEmojiTriggers(raw).filter((trigger) => !value.includes(trigger));
    if (normalized.length > 0) {
      onChange([...value, ...normalized].slice(0, 3));
    }
  };

  const flushDraft = (raw: string) => {
    addTriggers(raw);
    setDraft('');
  };

  const handleDraftChange = (next: string) => {
    if (value.length >= 3) return;
    const normalized = normalizeEmojiTriggers(next);
    // A complete emoji (pasted or from the system emoji keyboard) is committed
    // right away; anything still being typed stays in the draft.
    if (normalized.length > 0 && normalized.join('') === next.trim()) {
      addTriggers(next);
      setDraft('');
      return;
    }
    setDraft(next);
  };

  return (
    <div className="space-y-2">
      <div className="flex min-h-11 flex-wrap items-center gap-1.5 rounded-xl border border-border/70 bg-muted/15 px-2.5 py-1.5 focus-within:border-primary/50">
        {value.map((trigger) => (
          <span
            key={trigger}
            className="inline-flex items-center gap-1 rounded-lg bg-primary/10 py-0.5 pl-2 pr-1 text-lg leading-none text-foreground"
          >
            {trigger}
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChange(value.filter((item) => item !== trigger))}
              className="grid h-5 w-5 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              aria-label={`Удалить триггер ${trigger}`}
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
        {value.length < 3 ? (
          <input
            value={draft}
            disabled={disabled}
            onChange={(event) => handleDraftChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                flushDraft(draft);
              }
            }}
            onBlur={() => {
              if (draft.trim()) flushDraft(draft);
            }}
            placeholder={value.length === 0 ? 'Например 😀 или 🔥' : 'Ещё один…'}
            className="min-w-[7rem] flex-1 bg-transparent py-1 text-base outline-none placeholder:text-sm placeholder:text-muted-foreground/70"
            aria-label="Стандартные эмодзи-триггеры"
          />
        ) : (
          <span className="px-1 text-xs text-muted-foreground">Максимум 3 триггера</span>
        )}
      </div>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        Необязательно. Когда кто-то введёт этот обычный эмодзи, редактор предложит ваш вариант.
      </p>
    </div>
  );
}
