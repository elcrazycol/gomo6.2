import { useEffect, useRef, useState } from 'react';
import { ImagePlus, Loader2, X } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/integrations/api/compat';
import { removeFile, storageUrl, uploadFile } from '@/utils/storage';
import { processEmojiImage } from '@/utils/emojiCompression';
import { Switch } from '@/components/ui/switch';
import { PACK_KIND_CONFIG, type PackKind } from '@/lib/assetPacks';
import './PackEditor.css';

interface EmojiPackFormProps {
  initialData?: {
    id: string;
    name: string;
    slug: string;
    description: string | null;
    icon_url: string | null;
    is_public?: boolean;
  };
  /** Called after the pack is saved; carries the pack id for created packs. */
  onSuccess: (packId?: string) => void;
  /** Omitted in the inline editor — the editor lives on a single page. */
  onCancel?: () => void;
  /** Shown when no custom icon is set: the pack's first item becomes its icon. */
  autoIconUrl?: string | null;
  kind?: PackKind;
}

const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
  і: 'i', ї: 'yi', є: 'ye', ґ: 'g',
};

export function slugify(text: string): string {
  const transliterated = Array.from(text.toLowerCase())
    .map((ch) => TRANSLIT[ch] ?? ch)
    .join('');
  return transliterated
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 96)
    .replace(/-+$/g, '');
}

function randomPackSlug(): string {
  return `pack-${Math.random().toString(36).slice(2, 8)}`;
}

export function EmojiPackForm({ initialData, onSuccess, onCancel, autoIconUrl, kind = 'emoji' }: EmojiPackFormProps) {
  const config = PACK_KIND_CONFIG[kind];
  const [name, setName] = useState(initialData?.name || '');
  const [slug, setSlug] = useState(initialData?.slug || '');
  const [description, setDescription] = useState(initialData?.description || '');
  const [isPublic, setIsPublic] = useState(initialData?.is_public ?? true);
  const [iconFile, setIconFile] = useState<File | null>(null);
  const [iconPreview, setIconPreview] = useState<string | null>(
    initialData?.icon_url ? storageUrl('emojis', initialData.icon_url) : null,
  );
  const [iconProcessing, setIconProcessing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [isSlugManual, setIsSlugManual] = useState(Boolean(initialData?.slug));
  const iconInputRef = useRef<HTMLInputElement>(null);
  const objectUrlRef = useRef<string | null>(null);

  useEffect(() => () => {
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
  }, []);

  // Keep the form in sync when the parent reloads the pack after a save.
  useEffect(() => {
    if (!initialData) return;
    setName(initialData.name);
    setSlug(initialData.slug);
    setDescription(initialData.description || '');
    setIsPublic(initialData.is_public ?? true);
    if (!iconFile) {
      setIconPreview(initialData.icon_url ? storageUrl('emojis', initialData.icon_url) : null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialData?.id, initialData?.name, initialData?.slug, initialData?.description, initialData?.icon_url, initialData?.is_public]);

  const handleNameChange = (value: string) => {
    setName(value);
    if (!isSlugManual) setSlug(slugify(value));
  };

  const handleSlugChange = (value: string) => {
    setSlug(value.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/--+/g, '-').replace(/^-/, '').slice(0, 96));
    setIsSlugManual(true);
  };

  const handleIconFile = async (file: File) => {
    setIconProcessing(true);
    try {
      const processed = await processEmojiImage(file);
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
      const url = URL.createObjectURL(processed.file);
      objectUrlRef.current = url;
      setIconFile(processed.file);
      setIconPreview(url);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Не удалось обработать изображение');
    } finally {
      setIconProcessing(false);
      if (iconInputRef.current) iconInputRef.current.value = '';
    }
  };

  const removeIcon = () => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    setIconFile(null);
    setIconPreview(null);
  };

  const shownIconPreview = iconPreview ?? autoIconUrl ?? null;

  const uploadIcon = async (userId: string, packId: string): Promise<string> => {
    if (!iconFile) throw new Error('Нет иконки для загрузки');
    const ext = iconFile.name.split('.').pop()?.toLowerCase() || 'webp';
    // Unique key per upload: replacing a pack icon must bust caches immediately
    // (and lets the immutable cache rule apply to it).
    const key = `${userId}/${packId}/_icon_${Date.now()}.${ext}`;
    const uploaded = await uploadFile('emojis', key, iconFile, undefined, false);
    return uploaded.path;
  };

  const handleSubmit = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      toast.error('Введите название пака');
      return;
    }

    setSaving(true);
    try {
      const { data: { user } } = await api.auth.getUser();
      if (!user) {
        toast.error('Необходима авторизация');
        return;
      }

      const isSlugTaken = async (candidate: string): Promise<boolean> => {
        let query = api.from(config.packsTable, { ttlMs: 0 }).select('id').eq('slug', candidate);
        if (initialData) query = query.neq('id', initialData.id);
        const { data } = await query.maybeSingle();
        return Boolean(data);
      };

      let finalSlug = slug.trim() || slugify(trimmedName) || randomPackSlug();
      if (await isSlugTaken(finalSlug)) {
        if (!initialData && !isSlugManual) {
          // Auto-generated address collided with another pack — pick a fresh
          // suffix silently instead of failing the save.
          do {
            finalSlug = `${slugify(trimmedName) || 'pack'}-${Math.random().toString(36).slice(2, 6)}`;
          } while (await isSlugTaken(finalSlug));
        } else {
          toast.error('Такая ссылка уже занята — выберите другую');
          return;
        }
      }

      if (initialData) {
        let iconUrl: string | null = initialData.icon_url ?? null;
        if (iconFile) {
          iconUrl = await uploadIcon(user.id, initialData.id);
        } else if (!iconPreview) {
          iconUrl = null;
        }
        const { error } = await api
          .from(config.packsTable)
          .update({
            name: trimmedName,
            slug: finalSlug,
            description: description.trim() || null,
            icon_url: iconUrl,
            is_public: isPublic,
          })
          .eq('id', initialData.id);
        if (error) throw error;
        if (initialData.icon_url && iconUrl !== initialData.icon_url) {
          void removeFile('emojis', initialData.icon_url).catch(() => undefined);
        }
        if (iconFile) {
          setIconFile(null);
          if (objectUrlRef.current) {
            URL.revokeObjectURL(objectUrlRef.current);
            objectUrlRef.current = null;
          }
        }
        toast.success('Пак обновлён');
        onSuccess(initialData.id);
        return;
      }

      const { data, error } = await api
        .from(config.packsTable)
        .insert({
          name: trimmedName,
          slug: finalSlug,
          description: description.trim() || null,
          icon_url: null,
          is_public: isPublic,
        });
      if (error) throw error;
      const packId = (data as { id?: string } | null)?.id;
      if (packId && iconFile) {
        try {
          const iconUrl = await uploadIcon(user.id, packId);
          const { error: iconError } = await api
            .from(config.packsTable)
            .update({ icon_url: iconUrl })
            .eq('id', packId);
          if (iconError) throw iconError;
        } catch (iconErr) {
          console.error('Error uploading pack icon:', iconErr);
          toast.error('Пак создан, но иконку не удалось загрузить');
        }
      }
      toast.success('Пак создан');
      onSuccess(packId);
    } catch (err) {
      console.error('Error saving pack:', err);
      const message = err instanceof Error && err.message && !/database error/i.test(err.message)
        ? err.message
        : 'Ошибка сохранения';
      toast.error(message);
    } finally {
      setSaving(false);
    }
  };

  const busy = saving || iconProcessing;

  return (
    <div className="pack-form">
      <div className="pack-identity">
        <button
          type="button"
          onClick={() => iconInputRef.current?.click()}
          disabled={busy}
          title="Выбрать иконку пака"
          aria-label="Выбрать иконку пака"
          className="pack-icon-picker"
        >
          {iconProcessing ? (
            <Loader2 className="animate-spin" />
          ) : shownIconPreview ? (
            <img src={shownIconPreview} alt="Иконка пака" draggable={false} />
          ) : (
            <ImagePlus strokeWidth={1.7} />
          )}
        </button>
        <input
          ref={iconInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void handleIconFile(file);
          }}
        />

        <div className="pack-identity-main">
          <label htmlFor="pack-name" className="pack-label">
            Название
          </label>
          <input
            id="pack-name"
            className="pack-name-input"
            placeholder={config.defaultNamePlaceholder}
            value={name}
            maxLength={100}
            autoFocus={!initialData}
            onChange={(event) => handleNameChange(event.target.value)}
            disabled={saving}
          />
          {iconPreview && (
            <button
              type="button"
              onClick={removeIcon}
              disabled={saving}
              className="pack-icon-remove"
            >
              <X aria-hidden="true" />
              убрать
            </button>
          )}
        </div>
      </div>

      <p className="pack-icon-hint">
        {shownIconPreview && !iconPreview
          ? `Сейчас используется первый ${kind === 'sticker' ? 'стикер' : 'эмодзи'} пака. Нажмите на квадрат, чтобы выбрать свою иконку.`
          : `Необязательно. Если не выбрать — иконкой станет первый ${kind === 'sticker' ? 'стикер' : 'эмодзи'} пака.`}
      </p>

      <div className="pack-form-fields">
        <div className="pack-field">
          <label htmlFor="pack-slug" className="pack-label">
            Ссылка
          </label>
          <div className="pack-slug-box">
            <span className="pack-slug-prefix">{config.slugSuffix}</span>
            <input
              id="pack-slug"
              className="pack-slug-input"
              placeholder={config.slugPlaceholder}
              value={slug}
              onChange={(event) => handleSlugChange(event.target.value)}
              disabled={saving}
            />
          </div>
        </div>

        <div className="pack-field">
          <label htmlFor="pack-desc" className="pack-label">
            Описание
          </label>
          <textarea
            id="pack-desc"
            className="pack-desc-input"
            placeholder="Пара слов о паке — необязательно"
            value={description}
            maxLength={500}
            rows={2}
            onChange={(event) => setDescription(event.target.value)}
            disabled={saving}
          />
        </div>

        <div className="pack-public-row">
          <div className="pack-public-copy">
            <span className="pack-public-title">Публичный пак</span>
            <span className="pack-public-sub">Виден в каталоге и по ссылке</span>
          </div>
          <Switch
            checked={isPublic}
            onCheckedChange={setIsPublic}
            disabled={saving}
            aria-label="Публичный пак"
          />
        </div>
      </div>

      <div className="pack-form-actions">
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            disabled={saving}
            className="pack-cancel"
          >
            Отмена
          </button>
        )}
        <button
          type="button"
          onClick={() => void handleSubmit()}
          disabled={busy || !name.trim()}
          className="pack-submit"
        >
          {saving && <Loader2 className="animate-spin" />}
          {initialData ? 'Сохранить' : 'Создать пак'}
        </button>
      </div>
    </div>
  );
}
