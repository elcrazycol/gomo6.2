import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, ExternalLink, Loader2, Settings2 } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/integrations/api/compat';
import { uploadFile, removeFile, storageUrl } from '@/utils/storage';
import { processEmojiImage, validateEmojiFile } from '@/utils/emojiCompression';
import { EmojiPackForm } from '@/components/emoji/EmojiPackForm';
import { EmojiUploader } from '@/components/emoji/EmojiUploader';
import { EmojiGrid } from '@/components/emoji/EmojiGrid';
import { EmojiDetailsDialog } from '@/components/emoji/EmojiDetailsDialog';
import { useEmojiData } from '@/contexts/EmojiDataContext';
import type { EmojiData } from '@/contexts/EmojiDataContext';

interface PackData {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  icon_url: string | null;
  author_id: string;
  emoji_count: number;
  is_public: boolean;
}

interface PendingEmoji {
  id: string;
  name: string;
  previewUrl: string;
  source: File;
  status: 'processing' | 'uploading';
}

export default function EmojiPackEdit() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { refreshData } = useEmojiData();
  const [pack, setPack] = useState<PackData | null>(null);
  const [emojis, setEmojis] = useState<EmojiData[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [pending, setPending] = useState<PendingEmoji[]>([]);
  const [editingEmoji, setEditingEmoji] = useState<EmojiData | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const sortOrderRef = useRef(0);

  const loadPack = useCallback(async (silent = false) => {
    if (!id) return;
    try {
      const { data: { user } } = await api.auth.getUser();
      if (!user) {
        navigate('/auth');
        return;
      }
      setUserId(user.id);
      const { data: packData } = await api.from('emoji_packs').select('*').eq('id', id).single();
      if (!packData || packData.author_id !== user.id) {
        toast.error('Пак не найден');
        navigate('/emojis/my');
        return;
      }
      setPack(packData as PackData);
      const { data: emojiData } = await api
        .from('custom_emojis')
        .select('*')
        .eq('pack_id', id)
        .order('sort_order', { ascending: true });
      const rows = ((emojiData || []) as EmojiData[]).map((emoji) => ({
        ...emoji,
        unicode_triggers: emoji.unicode_triggers || [],
      }));
      setEmojis(rows);
      const maxSort = rows.reduce((max, emoji) => {
        const raw = (emoji as EmojiData & { sort_order?: number }).sort_order;
        return typeof raw === 'number' && raw > max ? raw : max;
      }, -1);
      sortOrderRef.current = Math.max(maxSort + 1, rows.length);
    } catch (err) {
      console.error('Error loading pack:', err);
      toast.error('Ошибка загрузки');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [id, navigate]);

  useEffect(() => {
    void loadPack();
  }, [loadPack]);

  const handleFiles = useCallback(async (files: File[]) => {
    if (!pack || !userId || files.length === 0) return;
    const valid: File[] = [];
    for (const file of files) {
      const validation = validateEmojiFile(file);
      if (!validation.valid) {
        toast.error(`${file.name}: ${validation.error || 'неподдерживаемый файл'}`);
        continue;
      }
      valid.push(file);
    }
    if (valid.length === 0) return;

    const batch: PendingEmoji[] = valid.map((file, index) => ({
      id: `${Date.now()}-${index}-${Math.random().toString(36).slice(2, 6)}`,
      name: file.name,
      previewUrl: URL.createObjectURL(file),
      source: file,
      status: 'processing',
    }));
    setPending((prev) => [...prev, ...batch]);

    const updatePending = (itemId: string, patch: Partial<PendingEmoji>) => {
      setPending((prev) => prev.map((item) => (item.id === itemId ? { ...item, ...patch } : item)));
    };
    const removePending = (itemId: string) => {
      setPending((prev) => prev.filter((item) => item.id !== itemId));
    };

    let cursor = 0;
    let addedCount = 0;
    const worker = async () => {
      while (true) {
        const index = cursor++;
        if (index >= batch.length) return;
        const item = batch[index];
        try {
          const processed = await processEmojiImage(item.source);
          updatePending(item.id, { status: 'uploading' });
          const ext = processed.file.name.split('.').pop()?.toLowerCase() || 'webp';
          const key = `${userId}/${pack.id}/${Date.now()}_${Math.random().toString(36).slice(2, 6)}.${ext}`;
          const uploaded = await uploadFile('emojis', key, processed.file, undefined, false);
          const baseName = item.name
            .replace(/\.[^.]+$/, '')
            .replace(/[_-]+/g, ' ')
            .trim()
            .slice(0, 200) || 'custom emoji';
          const isAnimated = uploaded.emoji?.animated ?? processed.isAnimated;
          const sortOrder = sortOrderRef.current++;
          const { data, error } = await api.from('custom_emojis').insert({
            pack_id: pack.id,
            name: baseName,
            image_url: uploaded.path,
            is_animated: isAnimated,
            unicode_triggers: [],
            sort_order: sortOrder,
          });
          if (error) {
            await removeFile('emojis', uploaded.path).catch(() => undefined);
            throw error;
          }
          const inserted = (data && typeof data === 'object' ? data : {}) as { id?: string };
          if (!inserted.id) throw new Error('insert returned no id');
          const created: EmojiData = {
            id: inserted.id,
            pack_id: pack.id,
            name: baseName,
            image_url: uploaded.path,
            is_animated: isAnimated,
            unicode_triggers: [],
          };
          addedCount += 1;
          setEmojis((prev) => [...prev, created]);
          removePending(item.id);
          URL.revokeObjectURL(item.previewUrl);
        } catch (err) {
          console.error('Error adding emoji:', err);
          toast.error(`Не удалось добавить «${item.name}»`);
          removePending(item.id);
          URL.revokeObjectURL(item.previewUrl);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(2, batch.length) }, () => worker()));
    if (addedCount > 0) {
      toast.success(addedCount === 1 ? 'Эмодзи добавлен' : `Добавлено эмодзи: ${addedCount}`);
      void refreshData();
    }
  }, [pack, userId, refreshData]);

  const handleSaveEmoji = useCallback(async (emoji: EmojiData, triggers: string[]) => {
    const { error } = await api
      .from('custom_emojis')
      .update({ unicode_triggers: triggers })
      .eq('id', emoji.id);
    if (error) {
      toast.error('Не удалось сохранить');
      throw error;
    }
    setEmojis((prev) => prev.map((item) => (item.id === emoji.id ? { ...item, unicode_triggers: triggers } : item)));
    toast.success('Сохранено');
    void refreshData();
  }, [refreshData]);

  const handleDeleteEmoji = useCallback(async (emoji: EmojiData) => {
    const { error } = await api
      .from('custom_emojis')
      .delete()
      .eq('id', emoji.id);
    if (error) {
      toast.error('Не удалось удалить эмодзи');
      throw error;
    }
    setEmojis((prev) => prev.filter((item) => item.id !== emoji.id));
    await removeFile('emojis', emoji.image_url).catch(() => undefined);
    toast.success('Эмодзи удалён');
    void refreshData();
  }, [refreshData]);

  if (loading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center bg-background">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (!pack) return null;

  const busyLabel = pending.length > 0
    ? `${pending.some((item) => item.status === 'processing') ? 'Обрабатываем' : 'Загружаем'} ${pending.length}…`
    : 'Обрабатываем…';

  return (
    <main className="mx-auto w-full max-w-2xl px-4 pb-24 pt-2">
      <header className="flex items-center gap-2 py-2">
        <button
          type="button"
          onClick={() => navigate('/emojis/my')}
          aria-label="Назад"
          className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <ArrowLeft className="h-[18px] w-[18px]" />
        </button>
        {pack.icon_url ? (
          <img
            src={storageUrl('emojis', pack.icon_url) || ''}
            alt={pack.name}
            className="h-9 w-9 shrink-0 rounded-xl bg-muted/20 object-contain p-0.5"
            draggable={false}
          />
        ) : null}
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-base font-semibold tracking-tight">{pack.name}</h1>
          <p className="truncate text-[11px] text-muted-foreground">
            {emojis.length} эмодзи{pack.is_public ? ` · /${pack.slug}` : ' · приватный'}
          </p>
        </div>
        {pack.is_public && (
          <Link
            to={`/emojis/pack/${pack.slug}`}
            title="Открыть страницу пака"
            aria-label="Открыть страницу пака"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            <ExternalLink className="h-[17px] w-[17px]" />
          </Link>
        )}
        <button
          type="button"
          onClick={() => setShowForm((value) => !value)}
          title={showForm ? 'Скрыть настройки' : 'Настроить пак'}
          aria-label={showForm ? 'Скрыть настройки' : 'Настроить пак'}
          aria-expanded={showForm}
          className={`grid h-9 w-9 shrink-0 place-items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 ${
            showForm ? 'bg-primary/15 text-primary' : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground'
          }`}
        >
          <Settings2 className="h-[18px] w-[18px]" />
        </button>
      </header>

      {showForm && (
        <section className="border-b border-border/50 pb-6 pt-4">
          <EmojiPackForm
            initialData={pack}
            onSuccess={() => {
              setShowForm(false);
              void loadPack(true);
              void refreshData();
            }}
            onCancel={() => setShowForm(false)}
          />
        </section>
      )}

      <section className="pt-4">
        <EmojiUploader
          onFiles={(files) => void handleFiles(files)}
          busy={pending.length > 0}
          busyLabel={busyLabel}
        />
      </section>

      <section className="pt-6">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="text-xs font-medium uppercase tracking-[0.08em] text-muted-foreground">
            Эмодзи
          </h2>
          <span className="text-[11px] tabular-nums text-muted-foreground">{emojis.length}</span>
        </div>

        {pending.length > 0 && (
          <div className="mb-1 grid grid-cols-5 gap-1 sm:grid-cols-7 md:grid-cols-8">
            {pending.map((item) => (
              <div
                key={item.id}
                className="relative grid aspect-square w-full place-items-center rounded-xl bg-muted/20 p-1.5"
                title={item.name}
              >
                <img src={item.previewUrl} alt="" className="h-full w-full object-contain opacity-60" draggable={false} />
                <div className="absolute inset-0 grid place-items-center rounded-xl bg-background/40">
                  <Loader2 className="h-4 w-4 animate-spin text-primary" />
                </div>
              </div>
            ))}
          </div>
        )}

        {emojis.length > 0 ? (
          <EmojiGrid emojis={emojis} onEdit={setEditingEmoji} />
        ) : pending.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border/60 py-10 text-center text-sm text-muted-foreground">
            Пока пусто — добавьте первый эмодзи выше.
          </div>
        ) : null}
      </section>

      <EmojiDetailsDialog
        emoji={editingEmoji}
        onClose={() => setEditingEmoji(null)}
        onSave={handleSaveEmoji}
        onDelete={handleDeleteEmoji}
      />
    </main>
  );
}
