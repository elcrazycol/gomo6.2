import { useEffect, useState } from 'react';
import { Loader2, Trash2 } from 'lucide-react';
import type { EmojiData } from '@/contexts/EmojiDataContext';
import { storageUrl } from '@/utils/storage';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { EmojiTriggerInput } from './EmojiTriggerInput';
import type { PackKind } from '@/lib/assetPacks';

export interface EmojiDetailsUpdate {
  name: string;
  triggers: string[];
}

interface EmojiDetailsDialogProps {
  emoji: EmojiData | null;
  onClose: () => void;
  onSave: (emoji: EmojiData, update: EmojiDetailsUpdate) => Promise<void>;
  onDelete: (emoji: EmojiData) => Promise<void>;
  kind?: PackKind;
}

export function EmojiDetailsDialog({ emoji, onClose, onSave, onDelete, kind = 'emoji' }: EmojiDetailsDialogProps) {
  const [name, setName] = useState('');
  const [triggers, setTriggers] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    setName(emoji?.name ?? '');
    setTriggers(emoji?.unicode_triggers ?? []);
    setConfirmDelete(false);
    setSaving(false);
    setDeleting(false);
  }, [emoji]);

  const busy = saving || deleting;
  const initialName = emoji?.name ?? '';
  const initialTriggers = emoji?.unicode_triggers ?? [];
  const trimmedName = name.trim();
  const changed =
    trimmedName !== initialName ||
    triggers.length !== initialTriggers.length ||
    triggers.some((trigger, index) => trigger !== initialTriggers[index]);

  const handleSave = async () => {
    if (!emoji || busy) return;
    if (!trimmedName) return;
    setSaving(true);
    try {
      await onSave(emoji, { name: trimmedName, triggers });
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
      <DialogContent className="gap-4 overflow-hidden rounded-lg border-border/70 bg-card p-5 shadow-xl sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="text-base font-semibold">{kind === 'sticker' ? 'Настройки стикера' : 'Настройки эмодзи'}</DialogTitle>
          <DialogDescription className="truncate text-xs">
            {emoji?.name || (kind === 'sticker' ? 'Стикер' : 'Кастомный эмодзи')}
          </DialogDescription>
        </DialogHeader>

        {emoji && (
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="grid h-20 w-20 shrink-0 place-items-center rounded-md border border-border/50 bg-muted/15 p-2">
                <img
                  src={storageUrl('emojis', emoji.image_url) || ''}
                  alt={emoji.name}
                  draggable={false}
                  className="h-full w-full object-contain"
                />
              </div>
              <div className="min-w-0 flex-1 space-y-1.5">
                <Label htmlFor="emoji-name" className="text-xs font-medium text-muted-foreground">
                  Название
                </Label>
                <Input
                  id="emoji-name"
                  value={name}
                  maxLength={200}
                  disabled={busy}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Название эмодзи"
                  className="h-9 rounded-md border-border/70 bg-muted/15 text-sm"
                />
              </div>
            </div>
            {kind !== 'sticker' && (
              <EmojiTriggerInput value={triggers} onChange={setTriggers} disabled={busy} />
            )}
          </div>
        )}

        <div className="flex items-center gap-1.5 border-t border-border/50 pt-4">
          <button
            type="button"
            onClick={() => void handleDelete()}
            disabled={busy}
            className={`inline-flex h-9 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 ${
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
            className="inline-flex h-9 items-center rounded-md px-3 text-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            Закрыть
          </button>
          {changed && (
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={busy || !trimmedName}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3.5 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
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
