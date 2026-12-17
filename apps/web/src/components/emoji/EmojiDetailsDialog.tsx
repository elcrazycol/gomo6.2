import { useEffect, useState } from 'react';
import { Loader2, Trash2 } from 'lucide-react';
import type { EmojiData } from '@/contexts/EmojiDataContext';
import { storageUrl } from '@/utils/storage';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { EmojiTriggerInput } from './EmojiTriggerInput';

interface EmojiDetailsDialogProps {
  emoji: EmojiData | null;
  onClose: () => void;
  onSave: (emoji: EmojiData, triggers: string[]) => Promise<void>;
  onDelete: (emoji: EmojiData) => Promise<void>;
}

export function EmojiDetailsDialog({ emoji, onClose, onSave, onDelete }: EmojiDetailsDialogProps) {
  const [triggers, setTriggers] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    setTriggers(emoji?.unicode_triggers ?? []);
    setConfirmDelete(false);
    setSaving(false);
    setDeleting(false);
  }, [emoji]);

  const busy = saving || deleting;
  const initialTriggers = emoji?.unicode_triggers ?? [];
  const changed = triggers.length !== initialTriggers.length || triggers.some((trigger, index) => trigger !== initialTriggers[index]);

  const handleSave = async () => {
    if (!emoji || busy) return;
    setSaving(true);
    try {
      await onSave(emoji, triggers);
      onClose();
    } catch {
      // parent surfaces the error toast
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!emoji || busy) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setDeleting(true);
    try {
      await onDelete(emoji);
      onClose();
    } catch {
      // parent surfaces the error toast
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Dialog open={Boolean(emoji)} onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="gap-4 overflow-hidden rounded-2xl border-border/70 bg-card p-5 shadow-2xl sm:max-w-sm sm:p-6">
        <DialogHeader>
          <DialogTitle className="text-base font-semibold">Эмодзи</DialogTitle>
          <DialogDescription className="truncate text-xs">
            {emoji?.name || 'Кастомный эмодзи'}
          </DialogDescription>
        </DialogHeader>

        {emoji && (
          <div className="space-y-4">
            <div className="mx-auto grid h-28 w-28 place-items-center rounded-2xl bg-muted/15 p-2">
              <img
                src={storageUrl('emojis', emoji.image_url) || ''}
                alt={emoji.name}
                draggable={false}
                className="h-full w-full object-contain"
              />
            </div>
            <EmojiTriggerInput value={triggers} onChange={setTriggers} disabled={busy} />
          </div>
        )}

        <div className="flex items-center gap-2 border-t border-border/50 pt-4">
          <button
            type="button"
            onClick={() => void handleDelete()}
            disabled={busy}
            className={`inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 ${
              confirmDelete
                ? 'bg-destructive text-destructive-foreground hover:opacity-90'
                : 'text-muted-foreground hover:bg-destructive/10 hover:text-destructive'
            }`}
          >
            {deleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
            {confirmDelete ? 'Точно удалить?' : 'Удалить'}
          </button>
          <div className="flex-1" />
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="inline-flex h-9 items-center rounded-full px-3.5 text-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            Закрыть
          </button>
          {changed && (
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={busy}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Сохранить
            </button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
