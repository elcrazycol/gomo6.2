import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, ChevronDown, Loader2, Package, Plus, X } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/integrations/api/compat';
import { uploadFile, removeFile, storageUrl } from '@/utils/storage';
import { processEmojiImage, validateEmojiFile } from '@/utils/emojiCompression';
import { EmojiPackForm } from '@/components/emoji/EmojiPackForm';
import { EmojiGrid } from '@/components/emoji/EmojiGrid';
import { EmojiDetailsDialog, type EmojiDetailsUpdate } from '@/components/emoji/EmojiDetailsDialog';
import type { EmojiData } from '@/contexts/EmojiDataContext';
import { PACK_KIND_CONFIG, usePackData, type PackKind } from '@/lib/assetPacks';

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
  status: 'staged' | 'processing' | 'uploading';
  sortOrder: number;
}

const EMOJI_COLUMNS = 'grid-cols-8 sm:grid-cols-10 md:grid-cols-12';
const STICKER_COLUMNS = 'grid-cols-4 sm:grid-cols-5';

export function EmojiPackEditor({ kind = 'emoji' }: { kind?: PackKind }) {
  const config = PACK_KIND_CONFIG[kind];
  const gridColumns = kind === 'sticker' ? STICKER_COLUMNS : EMOJI_COLUMNS;
  const tileClass = kind === 'sticker' ? 'rounded-lg p-1.5' : 'rounded-md p-1';
  const { id } = useParams<{ id: string }>();
  const createMode = !id;
  const navigate = useNavigate();
  const { refreshData } = usePackData(kind);

  // Back must return to the previous screen (marketplace/pack detail) and pop
  // history instead of pushing a new entry — the old navigate('/emojis?tab=mine')
  // ping-ponged between the editor and the list via browser back.
  const goBack = useCallback(() => {
    const idx = (window.history.state as { idx?: number } | null)?.idx;
    if (typeof idx === 'number' && idx > 0) navigate(-1);
    else navigate(`${config.basePath}?tab=mine`, { replace: true });
  }, [config.basePath, navigate]);
  const [pack, setPack] = useState<PackData | null>(null);
  const [emojis, setEmojis] = useState<EmojiData[]>([]);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<PendingEmoji[]>([]);
  const [editingEmoji, setEditingEmoji] = useState<EmojiData | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [createdPackId, setCreatedPackId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(createMode);
  const sortOrderRef = useRef(0);
  const pendingRef = useRef<PendingEmoji[]>([]);
  pendingRef.current = pending;
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => () => {
    for (const item of pendingRef.current) URL.revokeObjectURL(item.previewUrl);
  }, []);

  const loadPack = useCallback(async (silent = false) => {
    if (!id) return;
    try {
      const { data: { user } } = await api.auth.getUser();
      if (!user) {
        navigate('/auth');
        return;
      }
      setUserId(user.id);
      // ttlMs: 0 — the editor must always read the server state, never a 30s
      // stale cache entry from a previous visit or a pre-save snapshot.
      const { data: packData } = await api.from(config.packsTable, { ttlMs: 0 }).select('*').eq('id', id).single();
      if (!packData || packData.author_id !== user.id) {
        toast.error('Пак не найден');
        navigate(`${config.basePath}?tab=mine`);
        return;
      }
      setPack(packData as PackData);
      const { data: emojiData } = await api
        .from(config.itemsTable, { ttlMs: 0 })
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
  }, [config.basePath, config.packsTable, id, navigate]);

  useEffect(() => {
    if (id) {
      void loadPack();
      return;
    }
    // Create mode: resolve the uploader id up front; keep the editor on one
    // page and create the pack together with the staged emojis.
    let cancelled = false;
    void (async () => {
      try {
        const { data: { user } } = await api.auth.getUser();
        if (cancelled) return;
        if (!user) {
          navigate('/auth');
          return;
        }
        setUserId(user.id);
      } catch (err) {
        console.error('Error loading user:', err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [id, loadPack, navigate]);

  const updatePending = useCallback((itemId: string, patch: Partial<PendingEmoji>) => {
    setPending((prev) => prev.map((item) => (item.id === itemId ? { ...item, ...patch } : item)));
  }, []);

  const removePending = useCallback((itemId: string) => {
    setPending((prev) => {
      const item = prev.find((entry) => entry.id === itemId);
      if (item) URL.revokeObjectURL(item.previewUrl);
      return prev.filter((entry) => entry.id !== itemId);
    });
  }, []);

  const runUploadQueue = useCallback(async (packId: string, ownerId: string, items: PendingEmoji[]) => {
    let cursor = 0;
    let addedCount = 0;
    const worker = async () => {
      while (true) {
        const index = cursor++;
        if (index >= items.length) return;
        const item = items[index];
        try {
          updatePending(item.id, { status: 'processing' });
          const processed = await processEmojiImage(item.source);
          updatePending(item.id, { status: 'uploading' });
          const ext = processed.file.name.split('.').pop()?.toLowerCase() || 'webp';
          const key = `${ownerId}/${packId}/${Date.now()}_${Math.random().toString(36).slice(2, 6)}.${ext}`;
          const uploaded = await uploadFile('emojis', key, processed.file, undefined, false);
          const baseName = item.name
            .replace(/\.[^.]+$/, '')
            .replace(/[_-]+/g, ' ')
            .trim()
            .slice(0, 200) || 'custom emoji';
          const isAnimated = uploaded.emoji?.animated ?? processed.isAnimated;
          const insertRow: Record<string, unknown> = {
            pack_id: packId,
            name: baseName,
            image_url: uploaded.path,
            is_animated: isAnimated,
            sort_order: item.sortOrder,
          };
          if (kind === 'emoji') insertRow.unicode_triggers = [];
          const { data, error } = await api.from(config.itemsTable).insert(insertRow);
          if (error) {
            await removeFile('emojis', uploaded.path).catch(() => undefined);
            throw error;
          }
          const raw = Array.isArray(data) ? data[0] : data;
          const inserted = (raw && typeof raw === 'object' ? raw : {}) as { id?: string };
          if (!inserted.id) throw new Error('insert returned no id');
          const created: EmojiData & { sort_order?: number } = {
            id: inserted.id,
            pack_id: packId,
            name: baseName,
            image_url: uploaded.path,
            is_animated: isAnimated,
            unicode_triggers: [],
            sort_order: item.sortOrder,
          };
          addedCount += 1;
          setEmojis((prev) => (
            prev.some((emoji) => emoji.id === created.id)
              ? prev
              : [...prev, created].sort((a, b) => (
                ((a as EmojiData & { sort_order?: number }).sort_order ?? 0) -
                ((b as EmojiData & { sort_order?: number }).sort_order ?? 0)
              ))
          ));
          removePending(item.id);
        } catch (err) {
          console.error('Error adding emoji:', err);
          toast.error(`Не удалось добавить «${item.name}»`);
          removePending(item.id);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(2, items.length) }, () => worker()));
    if (addedCount > 0) {
      toast.success(
        kind === 'sticker'
          ? (addedCount === 1 ? 'Стикер добавлен' : `Добавлено стикеров: ${addedCount}`)
          : (addedCount === 1 ? 'Эмодзи добавлен' : `Добавлено эмодзи: ${addedCount}`),
      );
      void refreshData();
    }
    return addedCount;
  }, [config.itemsTable, kind, refreshData, removePending, updatePending]);

  const handleFiles = useCallback((files: File[]) => {
    if (files.length === 0) return;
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

    const start = sortOrderRef.current;
    sortOrderRef.current += valid.length;
    const batch: PendingEmoji[] = valid.map((file, index) => ({
      id: `${Date.now()}-${index}-${Math.random().toString(36).slice(2, 6)}`,
      name: file.name,
      previewUrl: URL.createObjectURL(file),
      source: file,
      status: !id ? 'staged' : 'processing',
      sortOrder: start + index,
    }));

    if (!id) {
      setPending((prev) => [...prev, ...batch]);
      return;
    }
    if (!pack || !userId) return;
    setPending((prev) => [...prev, ...batch]);
    void runUploadQueue(pack.id, userId, batch);
  }, [id, pack, runUploadQueue, userId]);

  const handleSaveEmoji = useCallback(async (emoji: EmojiData, update: EmojiDetailsUpdate) => {
    const patch = kind === 'sticker'
      ? { name: update.name }
      : { name: update.name, unicode_triggers: update.triggers };
    const { error } = await api
      .from(config.itemsTable)
      .update(patch)
      .eq('id', emoji.id);
    if (error) {
      toast.error('Не удалось сохранить');
      throw error;
    }
    setEmojis((prev) => prev.map((item) => (
      item.id === emoji.id
        ? { ...item, name: update.name, unicode_triggers: kind === 'sticker' ? [] : update.triggers }
        : item
    )));
    toast.success('Сохранено');
    void refreshData();
  }, [config.itemsTable, kind, refreshData]);

  const handleDeleteEmoji = useCallback(async (emoji: EmojiData) => {
    const { error } = await api
      .from(config.itemsTable)
      .delete()
      .eq('id', emoji.id);
    if (error) {
      toast.error(kind === 'sticker' ? 'Не удалось удалить стикер' : 'Не удалось удалить эмодзи');
      throw error;
    }
    setEmojis((prev) => prev.filter((item) => item.id !== emoji.id));
    await removeFile('emojis', emoji.image_url).catch(() => undefined);
    toast.success(kind === 'sticker' ? 'Стикер удалён' : 'Эмодзи удалён');
    void refreshData();
  }, [config.itemsTable, kind, refreshData]);

  const handleCreateSuccess = useCallback((packId?: string) => {
    if (!packId) {
      navigate(`${config.basePath}?tab=mine`);
      return;
    }
    setCreatedPackId(packId);
    const staged = pendingRef.current.filter((item) => item.status === 'staged');
    if (staged.length > 0 && userId) {
      void (async () => {
        await runUploadQueue(packId, userId, staged);
        void refreshData();
        navigate(`${config.basePath}/edit/${packId}`, { replace: true });
      })();
      return;
    }
    navigate(`${config.basePath}/edit/${packId}`, { replace: true });
  }, [config.basePath, navigate, refreshData, runUploadQueue, userId]);

  if (loading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center bg-background">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!createMode && !pack) return null;

  const uploading = pending.some((item) => item.status !== 'staged');
  const autoIconUrl = emojis[0]
    ? storageUrl('emojis', emojis[0].image_url)
    : pending[0]?.previewUrl ?? null;
  const headerIconSrc = pack?.icon_url
    ? storageUrl('emojis', pack.icon_url)
    : autoIconUrl;

  return (
    <main className="mx-auto w-full max-w-3xl px-4 pb-24 pt-2">
      <header className="flex items-center gap-2 py-2">
        <button
          type="button"
          onClick={goBack}
          aria-label="Назад"
          className="grid h-9 w-9 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <ArrowLeft className="h-[18px] w-[18px]" />
        </button>
        {headerIconSrc ? (
          <img
            src={headerIconSrc}
            alt={pack?.name || 'Иконка пака'}
            className="h-9 w-9 shrink-0 rounded-md bg-foreground/[0.04] object-contain p-0.5"
            draggable={false}
          />
        ) : (
          <div className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-foreground/[0.04] text-muted-foreground">
            <Package className="h-4 w-4" strokeWidth={1.7} />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-base font-semibold tracking-tight">
            {pack?.name || config.newPackTitle}
          </h1>
          <p className="truncate text-[11px] text-muted-foreground">
            {pack
              ? `${emojis.length} ${config.itemMany} · ${pack.is_public ? `/${pack.slug}` : 'приватный'}`
              : `Настройки и ${config.itemMany} на одной странице`}
          </p>
        </div>
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={uploading || Boolean(createdPackId)}
          title={kind === 'sticker' ? 'Добавить стикеры' : 'Добавить эмодзи'}
          aria-label={kind === 'sticker' ? 'Добавить стикеры' : 'Добавить эмодзи'}
          className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-primary text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          {uploading ? <Loader2 className="h-[18px] w-[18px] animate-spin" /> : <Plus className="h-[18px] w-[18px]" />}
        </button>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/png,image/jpeg,image/webp,image/gif"
          className="hidden"
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = '';
            if (files.length > 0) handleFiles(files);
          }}
        />
      </header>

      <section className="mt-1 rounded-lg bg-foreground/[0.035]">
        {createdPackId ? (
          <div className="flex items-center gap-2 p-4 py-3 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin text-primary" />
            {kind === 'sticker' ? 'Пак создан — загружаем стикеры…' : 'Пак создан — загружаем эмодзи…'}
          </div>
        ) : (
          <>
            {!createMode && (
              <button
                type="button"
                onClick={() => setSettingsOpen((value) => !value)}
                aria-expanded={settingsOpen}
                className="flex w-full items-center gap-2 px-4 py-3 text-left transition-colors hover:bg-muted/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">Настройки пака</p>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {pack?.is_public ? 'Публичный' : 'Приватный'} · /{pack?.slug}
                  </p>
                </div>
                <ChevronDown
                  className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${settingsOpen ? 'rotate-180' : ''}`}
                />
              </button>
            )}
            {(createMode || settingsOpen) && (
              <div className={createMode ? 'p-4' : 'border-t border-border/40 p-4'}>
                <EmojiPackForm
                  kind={kind}
                  initialData={pack ?? undefined}
                  autoIconUrl={pack?.icon_url ? null : autoIconUrl}
                  onSuccess={(packId) => {
                    if (createMode) {
                      handleCreateSuccess(packId);
                      return;
                    }
                    void loadPack(true);
                    void refreshData();
                  }}
                />
              </div>
            )}
          </>
        )}
      </section>

      <section className="pt-4">
        <div className="mb-2 flex items-baseline justify-between gap-2">
          <h2 className="text-xs font-medium uppercase tracking-[0.08em] text-muted-foreground">
            {kind === 'sticker' ? 'Стикеры' : 'Эмодзи'}
          </h2>
          <span className="text-[11px] tabular-nums text-muted-foreground">{emojis.length}</span>
        </div>

        {pending.length > 0 && (
          <div className={`mt-3 grid gap-1 ${gridColumns}`}>
            {pending.map((item) => (
              <div
                key={item.id}
                className={`relative grid aspect-square w-full place-items-center bg-foreground/[0.04] ${tileClass}`}
                title={item.name}
              >
                <img src={item.previewUrl} alt="" className="h-full w-full object-contain opacity-60" draggable={false} />
                <div className="absolute inset-0 grid place-items-center rounded-md bg-background/40">
                  {item.status === 'staged' ? (
                    <button
                      type="button"
                      onClick={() => removePending(item.id)}
                      aria-label={`Убрать ${item.name}`}
                      title="Убрать"
                      className="grid h-6 w-6 place-items-center rounded-md bg-background/90 text-muted-foreground shadow-sm transition-colors hover:text-destructive"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  ) : (
                    <Loader2 className="h-4 w-4 animate-spin text-primary" />
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {emojis.length > 0 ? (
          <div className="mt-3">
            <EmojiGrid
              emojis={emojis}
              onEdit={setEditingEmoji}
              columnsClassName={gridColumns}
              variant={kind}
            />
          </div>
        ) : pending.length === 0 ? (
          <div className="mt-2 rounded-lg bg-foreground/[0.03] py-8 text-center text-sm text-muted-foreground">
            {createMode
              ? `Нажмите + вверху, чтобы добавить ${kind === 'sticker' ? 'стикеры' : 'эмодзи'} — они загрузятся после создания пака.`
              : `Пока пусто — нажмите + вверху, чтобы добавить первый ${config.itemOne}.`}
          </div>
        ) : null}
      </section>

      <EmojiDetailsDialog
        kind={kind}
        emoji={editingEmoji}
        onClose={() => setEditingEmoji(null)}
        onSave={handleSaveEmoji}
        onDelete={handleDeleteEmoji}
      />
    </main>
  );
}
