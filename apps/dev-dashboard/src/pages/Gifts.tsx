import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { PentagramLoader } from "@/components/PentagramLoader";
import {
  ArrowLeft, Plus, Trash2, Gift, X, Upload, Sparkles, ImageIcon, Search, Percent,
} from "lucide-react";
import { toast } from "sonner";

// ─── Types ───────────────────────────────────────────────────────────────────

/** Upgrade models live in gift_layers with layer_type = "gift". */
interface GiftModelItem {
  id: string;
  gift_catalog_id: string;
  layer_type: "gift" | "background" | "symbol";
  image_url: string;
  name?: string;
  sort_order: number;
  drop_chance: number;
  chance_locked?: boolean;
  usage_count?: number;
}

interface GiftItem {
  id: string;
  name: string;
  description?: string;
  image_url: string;
  price: number;
  category: string;
  is_active: boolean;
  is_limited: boolean;
  max_quantity?: number;
  sold_count: number;
  sort_order: number;
  is_upgradable: boolean;
  upgrade_cost?: number | null;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function storageUrl(url: string) {
  if (!url) return "";
  if (url.startsWith("http")) return url;
  return `/storage/v1/object/gift-layers/${url}`;
}

async function uploadFile(file: File, bucket: string, key: string): Promise<string> {
  const token = api.getToken();
  if (!token) throw new Error("Not authenticated");

  const formData = new FormData();
  formData.append("file", file);
  formData.append("bucket", bucket);
  formData.append("key", key);

  const res = await fetch("/storage/v1/upload", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: formData,
  });

  const json = await res.json();
  if (!res.ok) throw new Error(json.error || "Upload failed");
  return key;
}

const MODEL_BAR_COLORS = [
  "hsl(160 55% 38%)",
  "hsl(268 50% 52%)",
  "hsl(350 65% 50%)",
  "hsl(150 12% 40%)",
  "hsl(225 12% 28%)",
  "hsl(38 70% 48%)",
];

// ─── Component ───────────────────────────────────────────────────────────────

const GiftAdmin = () => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [sessionChecked, setSessionChecked] = useState(false);
  const [selectedGift, setSelectedGift] = useState<GiftItem | null>(null);
  const [searchQuery, setSearchQuery] = useState("");

  // ── Editor state ──
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingGift, setEditingGift] = useState<GiftItem | null>(null);
  const [formName, setFormName] = useState("");
  const [formDesc, setFormDesc] = useState("");
  const [formPrice, setFormPrice] = useState(10);
  const [formCategory, setFormCategory] = useState("general");
  const [formActive, setFormActive] = useState(true);
  const [formLimited, setFormLimited] = useState(false);
  const [formMaxQty, setFormMaxQty] = useState(0);
  const [formSort, setFormSort] = useState(0);
  const [formUpgradable, setFormUpgradable] = useState(false);
  const [formUpgradeCost, setFormUpgradeCost] = useState(20);
  const [formImageUrl, setFormImageUrl] = useState("");
  const [baseImageFile, setBaseImageFile] = useState<File | null>(null);
  const [baseImagePreview, setBaseImagePreview] = useState("");
  const [uploadingBase, setUploadingBase] = useState(false);

  // ── Model upload / chance state ──
  const [dragOverModels, setDragOverModels] = useState(false);
  const [uploadingModels, setUploadingModels] = useState(false);
  const modelInputRef = useRef<HTMLInputElement>(null);
  const [chanceDrafts, setChanceDrafts] = useState<Record<string, string>>({});
  const [nameDrafts, setNameDrafts] = useState<Record<string, string>>({});
  const [chanceSavingId, setChanceSavingId] = useState<string | null>(null);
  const [nameSavingId, setNameSavingId] = useState<string | null>(null);

  // ── Drag & drop for base image ──
  const [dragOverBase, setDragOverBase] = useState(false);

  useEffect(() => {
    api.getSession().then(({ session }) => {
      if (!session) navigate("/login?redirect=/gifts");
      setSessionChecked(true);
    });
  }, []);

  const basePreviewRef = useRef("");
  basePreviewRef.current = baseImagePreview;

  useEffect(() => {
    return () => {
      if (basePreviewRef.current) URL.revokeObjectURL(basePreviewRef.current);
    };
  }, []);

  // ── Queries ──

  const { data: gifts, isLoading } = useQuery({
    queryKey: ["admin-gifts"],
    queryFn: async () => {
      const res = await api.fetch("/api/v1/admin/gifts");
      if (!res.ok) throw new Error("Failed to fetch gifts");
      const json = await res.json();
      return json.data as GiftItem[];
    },
    enabled: sessionChecked,
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });

  // Models are loaded for whichever gift is being viewed/edited.
  const modelsGiftId = editorOpen ? editingGift?.id : selectedGift?.id;

  const { data: layers, isLoading: layersLoading } = useQuery({
    queryKey: ["admin-gift-layers", modelsGiftId],
    queryFn: async () => {
      if (!modelsGiftId) return [];
      const res = await api.fetch(`/api/v1/admin/gifts/${modelsGiftId}/layers`);
      if (!res.ok) throw new Error("Failed to fetch layers");
      const json = await res.json();
      return json.data as GiftModelItem[];
    },
    enabled: !!modelsGiftId,
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });

  const models = useMemo(
    () => (layers ?? []).filter((l) => l.layer_type === "gift"),
    [layers],
  );

  // Keep local copies in sync with the catalog cache (is_upgradable changes
  // automatically after adding/removing the first model).
  useEffect(() => {
    if (!gifts) return;
    if (selectedGift) {
      const fresh = gifts.find((g) => g.id === selectedGift.id);
      if (fresh && fresh !== selectedGift) setSelectedGift(fresh);
    }
    if (editingGift) {
      const fresh = gifts.find((g) => g.id === editingGift.id);
      if (fresh && fresh !== editingGift) setEditingGift(fresh);
    }
  }, [gifts]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync the per-model chance inputs whenever the server list changes.
  useEffect(() => {
    setChanceDrafts(
      Object.fromEntries(models.map((m) => [m.id, String(m.drop_chance ?? 0)])),
    );
    setNameDrafts(
      Object.fromEntries(models.map((m) => [m.id, m.name || ""])),
    );
  }, [models]);

  // ── Gift mutations ──

  const createGift = useMutation({
    mutationFn: async () => {
      let imageUrl = formImageUrl.trim();
      const hasNewFile = baseImageFile && !imageUrl;

      if (!formName.trim() || (!imageUrl && !hasNewFile) || formPrice <= 0) {
        throw new Error("Заполните название, картинку и цену");
      }

      if (hasNewFile) imageUrl = "pending";

      const res = await api.fetch("/api/v1/admin/gifts", {
        method: "POST",
        body: JSON.stringify({
          name: formName.trim(),
          description: formDesc.trim() || null,
          image_url: imageUrl,
          price: formPrice,
          category: formCategory.trim() || "general",
          is_active: formActive,
          is_limited: formLimited,
          max_quantity: formLimited ? formMaxQty : null,
          sort_order: formSort,
          is_upgradable: formUpgradable,
          upgrade_cost: formUpgradable ? formUpgradeCost : null,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Не удалось создать подарок");
      const gift = json.data as GiftItem;

      if (baseImageFile) {
        try {
          const ext = baseImageFile.name.split(".").pop() || "png";
          const key = `gifts/${gift.id}/base.${ext}`;
          await uploadFile(baseImageFile, "gift-layers", key);
          const putRes = await api.fetch(`/api/v1/admin/gifts/${gift.id}`, {
            method: "PUT",
            body: JSON.stringify({ image_url: key }),
          });
          const putJson = await putRes.json().catch(() => ({}));
          if (!putRes.ok) throw new Error(putJson.error || "Не удалось сохранить картинку");
          gift.image_url = key;
        } catch (err: any) {
          await api.fetch(`/api/v1/admin/gifts/${gift.id}`, { method: "DELETE" }).catch(() => {});
          throw new Error(`Картинка не загрузилась: ${err.message}`);
        }
      }

      return gift;
    },
    onSuccess: (gift) => {
      queryClient.invalidateQueries({ queryKey: ["admin-gifts"] });
      toast.success("Подарок создан — теперь можно добавить модели");
      setEditingGift(gift);
      setSelectedGift(gift);
      setFormImageUrl(gift.image_url);
      setBaseImageFile(null);
      if (baseImagePreview) URL.revokeObjectURL(baseImagePreview);
      setBaseImagePreview("");
    },
    onError: (err: any) => toast.error(err.message),
  });

  const updateGift = useMutation({
    mutationFn: async () => {
      if (!editingGift) return null;
      let imageUrl = formImageUrl.trim();

      if (baseImageFile) {
        setUploadingBase(true);
        try {
          const ext = baseImageFile.name.split(".").pop() || "png";
          const key = `gifts/${editingGift.id}/base.${ext}`;
          await uploadFile(baseImageFile, "gift-layers", key);
          imageUrl = key;
        } finally {
          setUploadingBase(false);
        }
      }

      const res = await api.fetch(`/api/v1/admin/gifts/${editingGift.id}`, {
        method: "PUT",
        body: JSON.stringify({
          name: formName.trim(),
          description: formDesc.trim() || null,
          image_url: imageUrl,
          price: formPrice,
          category: formCategory.trim() || "general",
          is_active: formActive,
          is_limited: formLimited,
          max_quantity: formLimited ? formMaxQty : null,
          sort_order: formSort,
          is_upgradable: formUpgradable,
          upgrade_cost: formUpgradable ? formUpgradeCost : null,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Не удалось сохранить подарок");
      return json.data as GiftItem;
    },
    onSuccess: (gift) => {
      queryClient.invalidateQueries({ queryKey: ["admin-gifts"] });
      if (gift) {
        setEditingGift(gift);
        setSelectedGift(gift);
        setFormImageUrl(gift.image_url);
      }
      setBaseImageFile(null);
      if (baseImagePreview) URL.revokeObjectURL(baseImagePreview);
      setBaseImagePreview("");
      toast.success("Изменения сохранены");
    },
    onError: (err: any) => toast.error(err.message),
  });

  const deleteGift = useMutation({
    mutationFn: async (id: string) => {
      await api.fetch(`/api/v1/admin/gifts/${id}`, { method: "DELETE" });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin-gifts"] });
      toast.success("Подарок деактивирован");
      if (selectedGift) setSelectedGift(null);
    },
    onError: (err: any) => toast.error(err.message),
  });

  // ── Model mutations ──

  const deleteModel = useMutation({
    mutationFn: async (layerId: string) => {
      if (!editingGift) return;
      const res = await api.fetch(`/api/v1/admin/gifts/${editingGift.id}/layers/${layerId}`, {
        method: "DELETE",
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Не удалось удалить модель");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin-gift-layers", modelsGiftId] });
      queryClient.invalidateQueries({ queryKey: ["admin-gifts"] });
      toast.success("Модель удалена, шансы пересчитаны");
    },
    onError: (err: any) => toast.error(err.message),
  });

  const updateChance = useMutation({
    mutationFn: async ({ layerId, chance, auto }: { layerId: string; chance?: number; auto?: boolean }) => {
      if (!editingGift) return;
      const res = await api.fetch(
        `/api/v1/admin/gifts/${editingGift.id}/layers/${layerId}/chance`,
        {
          method: "PUT",
          body: JSON.stringify(auto ? { auto: true } : { drop_chance: chance }),
        },
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Не удалось изменить шанс");
    },
    onMutate: async ({ layerId, chance, auto }) => {
      setChanceSavingId(layerId);
      const key = ["admin-gift-layers", modelsGiftId];
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<GiftModelItem[]>(key);
      if (previous) {
        // Optimistically mirror the server rule: edited models are pinned,
        // only the still-automatic ones split the remainder evenly.
        const giftModels = previous
          .filter((l) => l.layer_type === "gift")
          .map((m) => {
            if (m.id !== layerId) return { ...m };
            if (auto) return { ...m, chance_locked: false };
            return { ...m, chance_locked: true, drop_chance: chance ?? m.drop_chance };
          });
        const lockedSum = giftModels.reduce(
          (sum, m) => sum + (m.chance_locked ? m.drop_chance : 0),
          0,
        );
        const unlocked = giftModels.filter((m) => !m.chance_locked);
        let remaining = 100 - lockedSum;
        if (remaining >= 0 && unlocked.length > 0) {
          const base = Math.floor(remaining / unlocked.length);
          const rem = remaining % unlocked.length;
          unlocked.forEach((m, idx) => {
            m.drop_chance = base + (idx < rem ? 1 : 0);
          });
        }
        const byId = new Map(giftModels.map((m) => [m.id, m]));
        queryClient.setQueryData<GiftModelItem[]>(
          key,
          previous.map((l) => (l.layer_type === "gift" ? byId.get(l.id) ?? l : l)),
        );
      }
      return { previous, key };
    },
    onSuccess: (_data, vars) => {
      queryClient.invalidateQueries({ queryKey: ["admin-gift-layers", modelsGiftId] });
      toast.success(vars.auto ? "Модель возвращена в авто-распределение" : "Шанс зафиксирован, автоматические модели пересчитаны");
    },
    onError: (err: any, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(context.key, context.previous);
      toast.error(err.message);
      setChanceDrafts(
        Object.fromEntries(models.map((m) => [m.id, String(m.drop_chance ?? 0)])),
      );
    },
    onSettled: () => setChanceSavingId(null),
  });

  const renameModel = useMutation({
    mutationFn: async ({ layerId, name }: { layerId: string; name: string }) => {
      if (!editingGift) return;
      const res = await api.fetch(`/api/v1/admin/gifts/${editingGift.id}/layers/${layerId}`, {
        method: "PUT",
        body: JSON.stringify({ name }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Не удалось переименовать модель");
    },
    onMutate: async ({ layerId, name }) => {
      setNameSavingId(layerId);
      const key = ["admin-gift-layers", modelsGiftId];
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<GiftModelItem[]>(key);
      if (previous) {
        queryClient.setQueryData<GiftModelItem[]>(
          key,
          previous.map((l) => (l.id === layerId ? { ...l, name } : l)),
        );
      }
      return { previous, key };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin-gift-layers", modelsGiftId] });
      queryClient.invalidateQueries({ queryKey: ["admin-gifts"] });
      toast.success("Название модели сохранено");
    },
    onError: (err: any, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(context.key, context.previous);
      toast.error(err.message);
      setNameDrafts(
        Object.fromEntries(models.map((m) => [m.id, m.name || ""])),
      );
    },
    onSettled: () => setNameSavingId(null),
  });

  const commitModelName = (model: GiftModelItem) => {
    const raw = (nameDrafts[model.id] ?? "").trim();
    if (!raw) {
      toast.error("Введите название модели");
      setNameDrafts((prev) => ({ ...prev, [model.id]: model.name || "" }));
      return;
    }
    if (raw === (model.name || "")) return;
    renameModel.mutate({ layerId: model.id, name: raw });
  };

  // ── Model upload ──

  const doModelUpload = useCallback(async (files: FileList | File[]) => {
    if (!editingGift || uploadingModels) return;
    setUploadingModels(true);
    const fileArray = Array.from(files).filter((f) => f.type === "image/png");

    if (fileArray.length === 0) {
      toast.error("Только PNG файлы");
      setUploadingModels(false);
      return;
    }

    let successCount = 0;
    for (const file of fileArray) {
      try {
        const key = `gifts/${editingGift.id}/models/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.png`;
        await uploadFile(file, "gift-layers", key);

        const layerRes = await api.fetch(`/api/v1/admin/gifts/${editingGift.id}/layers`, {
          method: "POST",
          body: JSON.stringify({
            layer_type: "gift",
            image_url: key,
            name: file.name.replace(/\.[^.]+$/, ""),
          }),
        });
        const json = await layerRes.json().catch(() => ({}));
        if (layerRes.ok) successCount++;
        else toast.error(json.error || `Ошибка загрузки ${file.name}`);
      } catch (err: any) {
        toast.error(`Ошибка: ${err.message}`);
      }
    }

    if (successCount > 0) {
      queryClient.invalidateQueries({ queryKey: ["admin-gift-layers", editingGift.id] });
      queryClient.invalidateQueries({ queryKey: ["admin-gifts"] });
      toast.success(`Добавлено моделей: ${successCount}`);
    }
    setUploadingModels(false);
  }, [editingGift, uploadingModels, queryClient]);

  // ── Drag & drop handlers ──

  const handleBaseImageDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragOverBase(false);
    const file = e.dataTransfer.files?.[0];
    if (file && file.type === "image/png") {
      if (baseImagePreview) URL.revokeObjectURL(baseImagePreview);
      setBaseImageFile(file);
      setBaseImagePreview(URL.createObjectURL(file));
    } else {
      toast.error("Только PNG");
    }
  }, [baseImagePreview]);

  const handleModelDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragOverModels(false);
    doModelUpload(e.dataTransfer.files);
  }, [doModelUpload]);

  // ── Form helpers ──

  const resetFormFields = () => {
    setFormName("");
    setFormDesc("");
    setFormImageUrl("");
    setFormPrice(10);
    setFormCategory("general");
    setFormActive(true);
    setFormLimited(false);
    setFormMaxQty(0);
    setFormSort(0);
    setFormUpgradable(false);
    setFormUpgradeCost(20);
    setBaseImageFile(null);
    if (baseImagePreview) URL.revokeObjectURL(baseImagePreview);
    setBaseImagePreview("");
  };

  const openCreateForm = () => {
    resetFormFields();
    setEditingGift(null);
    setEditorOpen(true);
  };

  const openEditForm = (gift: GiftItem) => {
    setEditingGift(gift);
    setFormName(gift.name);
    setFormDesc(gift.description || "");
    setFormImageUrl(gift.image_url || "");
    setFormPrice(gift.price);
    setFormCategory(gift.category);
    setFormActive(gift.is_active);
    setFormLimited(gift.is_limited);
    setFormMaxQty(gift.max_quantity || 0);
    setFormSort(gift.sort_order);
    setFormUpgradable(gift.is_upgradable);
    setFormUpgradeCost(gift.upgrade_cost || 20);
    setBaseImageFile(null);
    if (baseImagePreview) URL.revokeObjectURL(baseImagePreview);
    setBaseImagePreview("");
    setEditorOpen(true);
  };

  const closeEditor = () => {
    setEditorOpen(false);
    setEditingGift(null);
    resetFormFields();
  };

  const handleSubmit = () => {
    if (editingGift) updateGift.mutate();
    else createGift.mutate();
  };

  const commitChance = (model: GiftModelItem) => {
    const raw = chanceDrafts[model.id];
    const parsed = Number.parseInt(raw ?? "", 10);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
      toast.error("Шанс должен быть числом от 0 до 100");
      setChanceDrafts((prev) => ({ ...prev, [model.id]: String(model.drop_chance ?? 0) }));
      return;
    }
    if (parsed === model.drop_chance) return;
    updateChance.mutate({ layerId: model.id, chance: parsed });
  };

  // ── Derived data ──

  const activeGifts = gifts?.filter((g) => g.is_active).length || 0;
  const totalSold = gifts?.reduce((s, g) => s + g.sold_count, 0) || 0;
  const modelsTotalChance = models.reduce((sum, m) => sum + (m.drop_chance || 0), 0);

  const filteredGifts = gifts?.filter((g) => {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return g.name.toLowerCase().includes(q) || (g.description || "").toLowerCase().includes(q);
  });

  if (!sessionChecked || isLoading) {
    return <div className="flex items-center justify-center py-20"><PentagramLoader size="lg" /></div>;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Editor page
  // ─────────────────────────────────────────────────────────────────────────

  const previewSrc = baseImagePreview || (formImageUrl && formImageUrl !== "pending" ? storageUrl(formImageUrl) : "");
  const saving = createGift.isPending || updateGift.isPending || uploadingBase;

  if (editorOpen) {
    return (
      <div className="max-w-6xl space-y-6 pb-12">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <Button variant="ghost" size="icon" onClick={closeEditor} aria-label="Назад к каталогу">
              <ArrowLeft className="w-4 h-4" />
            </Button>
            <div className="min-w-0">
              <h1 className="text-2xl font-bold truncate">
                {editingGift ? editingGift.name : "Новый подарок"}
              </h1>
              <p className="text-sm text-muted-foreground">
                {editingGift ? "Редактирование подарка" : "Создание подарка"}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={closeEditor}>Закрыть</Button>
            <Button onClick={handleSubmit} disabled={saving}>
              {saving ? "Сохранение..." : editingGift ? "Сохранить" : "Создать подарок"}
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_380px] gap-6 items-start">
          {/* Left: settings */}
          <div className="space-y-6">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Основное</CardTitle>
              </CardHeader>
              <CardContent className="space-y-5">
                {/* Image */}
                <div>
                  <Label className="text-sm mb-2 block">Картинка *</Label>
                  <div
                    onDragOver={(e) => { e.preventDefault(); setDragOverBase(true); }}
                    onDragLeave={() => setDragOverBase(false)}
                    onDrop={handleBaseImageDrop}
                    onClick={() => {
                      const input = document.createElement("input");
                      input.type = "file";
                      input.accept = "image/png";
                      input.onchange = (e) => {
                        const file = (e.target as HTMLInputElement).files?.[0];
                        if (file) {
                          if (baseImagePreview) URL.revokeObjectURL(baseImagePreview);
                          setBaseImageFile(file);
                          setBaseImagePreview(URL.createObjectURL(file));
                        }
                      };
                      input.click();
                    }}
                    className={`border-2 border-dashed rounded-xl p-4 text-center cursor-pointer transition-colors ${
                      dragOverBase ? "border-primary bg-primary/5" : "border-muted-foreground/20 hover:border-muted-foreground/40"
                    }`}
                  >
                    {previewSrc ? (
                      <div className="flex items-center gap-4">
                        <img src={previewSrc} alt="preview" className="w-20 h-20 rounded-lg object-contain bg-muted/40" />
                        <div className="text-left">
                          <p className="text-sm font-medium">Заменить картинку</p>
                          <p className="text-xs text-muted-foreground mt-0.5">Перетащите PNG или нажмите</p>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-col items-center gap-2 py-4">
                        <ImageIcon className="w-7 h-7 text-muted-foreground/30" />
                        <p className="text-sm text-muted-foreground">Перетащите PNG или нажмите для выбора</p>
                      </div>
                    )}
                  </div>
                  <Input
                    value={formImageUrl}
                    onChange={(e) => {
                      setFormImageUrl(e.target.value);
                      setBaseImageFile(null);
                      if (baseImagePreview) {
                        URL.revokeObjectURL(baseImagePreview);
                        setBaseImagePreview("");
                      }
                    }}
                    placeholder="Или вставьте URL/путь к картинке"
                    className="mt-2 text-xs"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <Label className="text-sm">Название *</Label>
                    <Input
                      value={formName}
                      onChange={(e) => setFormName(e.target.value)}
                      placeholder="Например, Котик в шапке"
                      className="mt-1.5"
                    />
                  </div>
                  <div>
                    <Label className="text-sm">Категория</Label>
                    <Input
                      value={formCategory}
                      onChange={(e) => setFormCategory(e.target.value)}
                      placeholder="general"
                      className="mt-1.5"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-4">
                  <div>
                    <Label className="text-sm">Цена (дропсы) *</Label>
                    <Input
                      type="number"
                      min={1}
                      value={formPrice}
                      onChange={(e) => setFormPrice(parseInt(e.target.value) || 0)}
                      className="mt-1.5"
                    />
                  </div>
                  <div>
                    <Label className="text-sm">Порядок</Label>
                    <Input
                      type="number"
                      value={formSort}
                      onChange={(e) => setFormSort(parseInt(e.target.value) || 0)}
                      className="mt-1.5"
                    />
                  </div>
                  <div>
                    <Label className="text-sm">Продано</Label>
                    <div className="mt-1.5 h-9 flex items-center px-3 rounded-md border bg-muted/40 text-sm text-muted-foreground">
                      {editingGift?.sold_count ?? 0}
                    </div>
                  </div>
                </div>

                <div>
                  <Label className="text-sm">Описание</Label>
                  <Textarea
                    value={formDesc}
                    onChange={(e) => setFormDesc(e.target.value)}
                    placeholder="Короткое описание подарка..."
                    rows={3}
                    className="mt-1.5"
                  />
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Доступность</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <Switch checked={formActive} onCheckedChange={setFormActive} />
                    <span className="text-sm">Активен в каталоге</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <Switch checked={formLimited} onCheckedChange={setFormLimited} />
                    <span className="text-sm">Лимитированный выпуск</span>
                  </label>
                  {formLimited && (
                    <div className="flex items-center gap-2">
                      <Label className="text-sm text-muted-foreground">Кол-во</Label>
                      <Input
                        type="number"
                        min={1}
                        value={formMaxQty}
                        onChange={(e) => setFormMaxQty(parseInt(e.target.value) || 0)}
                        className="w-24 h-9"
                      />
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-amber-500" /> Улучшение
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <label className="flex items-center gap-2 cursor-pointer">
                  <Switch checked={formUpgradable} onCheckedChange={setFormUpgradable} />
                  <span className="text-sm font-medium">Подарок можно улучшать</span>
                </label>
                {formUpgradable && (
                  <div className="flex flex-wrap items-end gap-4">
                    <div className="w-52">
                      <Label className="text-xs text-muted-foreground">Стоимость улучшения (дропсы)</Label>
                      <Input
                        type="number"
                        min={1}
                        value={formUpgradeCost}
                        onChange={(e) => setFormUpgradeCost(parseInt(e.target.value) || 0)}
                        className="mt-1.5"
                      />
                    </div>
                    <p className="text-xs text-muted-foreground max-w-xs">
                      При улучшении случайно выбираются модель (справа) и один из 5 глобальных фонов.
                    </p>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          {/* Right: preview + models */}
          <div className="space-y-6">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Предпросмотр</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="rounded-xl border border-border/70 bg-muted/20 p-4">
                  <div className="aspect-square w-full max-w-[220px] mx-auto rounded-xl bg-muted/40 flex items-center justify-center overflow-hidden">
                    {previewSrc ? (
                      <img src={previewSrc} alt="" className="w-full h-full object-contain p-3" />
                    ) : (
                      <Gift className="w-10 h-10 text-muted-foreground/40" />
                    )}
                  </div>
                  <div className="mt-4">
                    <p className="font-semibold truncate">{formName.trim() || "Название подарка"}</p>
                    {formDesc.trim() && (
                      <p className="text-xs text-muted-foreground mt-1 line-clamp-2">{formDesc.trim()}</p>
                    )}
                    <div className="flex flex-wrap items-center gap-2 mt-2.5">
                      <Badge variant="secondary">{formPrice} дропсов</Badge>
                      <Badge variant="outline">{formCategory.trim() || "general"}</Badge>
                      {!formActive && <Badge variant="destructive">Неактивен</Badge>}
                      {formLimited && <Badge variant="outline">Лимит: {formMaxQty}</Badge>}
                      {formUpgradable && (
                        <Badge className="bg-amber-500/10 text-amber-600 border-amber-500/20">
                          <Sparkles className="w-3 h-3 mr-1" /> Улучшаемый
                        </Badge>
                      )}
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="text-base">Модели апгрейда</CardTitle>
                  <Badge variant="outline" className="text-xs">{models.length}</Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                {!editingGift ? (
                  <div className="rounded-lg border border-dashed border-muted-foreground/25 bg-muted/20 p-4 text-center">
                    <p className="text-xs text-muted-foreground">
                      Сначала сохраните подарок, затем здесь появится загрузка моделей и настройка шансов.
                    </p>
                  </div>
                ) : (
                  <>
                    <p className="text-xs text-muted-foreground">
                      Изменённый шанс фиксируется за моделью; остальные незафиксированные модели делят остаток поровну.
                    </p>

                    {models.length > 0 && (
                      <div className="space-y-1.5">
                        <div className="h-2 w-full rounded-full overflow-hidden flex bg-muted">
                          {models.map((m, i) => (
                            <div
                              key={m.id}
                              style={{
                                width: `${m.drop_chance || 0}%`,
                                background: MODEL_BAR_COLORS[i % MODEL_BAR_COLORS.length],
                              }}
                            />
                          ))}
                        </div>
                        <div className="flex justify-between text-[11px] text-muted-foreground">
                          <span>Распределение шансов</span>
                          <span className={modelsTotalChance === 100 ? "" : "text-amber-600"}>
                            Сумма: {modelsTotalChance}%
                          </span>
                        </div>
                      </div>
                    )}

                    <input
                      ref={modelInputRef}
                      type="file"
                      accept="image/png"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files) doModelUpload(e.target.files);
                        e.target.value = "";
                      }}
                    />

                    <div
                      onDragOver={(e) => { e.preventDefault(); setDragOverModels(true); }}
                      onDragLeave={() => setDragOverModels(false)}
                      onDrop={handleModelDrop}
                      onClick={() => modelInputRef.current?.click()}
                      className={`border-2 border-dashed rounded-xl p-4 text-center transition-colors cursor-pointer ${
                        dragOverModels ? "border-primary bg-primary/5" : "border-muted-foreground/20 hover:border-muted-foreground/40"
                      }`}
                    >
                      {uploadingModels ? (
                        <div className="flex flex-col items-center gap-2">
                          <PentagramLoader size="sm" />
                          <p className="text-xs text-muted-foreground">Загрузка...</p>
                        </div>
                      ) : (
                        <div className="flex flex-col items-center gap-1.5">
                          <Upload className="w-5 h-5 text-muted-foreground/40" />
                          <p className="text-sm text-muted-foreground">Загрузить PNG-модели</p>
                          <p className="text-[11px] text-muted-foreground/70">Перетащите файлы или нажмите · можно несколько</p>
                        </div>
                      )}
                    </div>

                    {layersLoading ? (
                      <div className="flex justify-center py-4"><PentagramLoader size="sm" /></div>
                    ) : models.length === 0 ? (
                      <p className="text-xs text-muted-foreground text-center">
                        Моделей пока нет. Добавьте хотя бы одну — подарок станет улучшаемым.
                      </p>
                    ) : (
                      <div className="grid grid-cols-2 gap-3">
                        {models.map((model, i) => {
                          const draft = chanceDrafts[model.id] ?? String(model.drop_chance ?? 0);
                          const savingThis = chanceSavingId === model.id;
                          return (
                            <div
                              key={model.id}
                              className="rounded-xl border border-border/70 bg-card overflow-hidden"
                            >
                              <div className="relative aspect-square bg-muted/40">
                                <img
                                  src={storageUrl(model.image_url)}
                                  alt={model.name || "Модель"}
                                  className="w-full h-full object-contain p-2"
                                />
                                <button
                                  type="button"
                                  title="Удалить модель"
                                  onClick={() => {
                                    if (window.confirm(`Удалить модель «${model.name || "без названия"}»?`)) {
                                      deleteModel.mutate(model.id);
                                    }
                                  }}
                                  className="absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-destructive text-destructive-foreground flex items-center justify-center shadow-sm hover:bg-destructive/90"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                                <div
                                  className="absolute bottom-1.5 left-1.5 w-2.5 h-2.5 rounded-full ring-2 ring-background"
                                  style={{ background: MODEL_BAR_COLORS[i % MODEL_BAR_COLORS.length] }}
                                />
                              </div>
                              <div className="p-2.5 space-y-2">
                                <div className="space-y-1">
                                  <Input
                                    value={nameDrafts[model.id] ?? ""}
                                    placeholder="Название модели"
                                    disabled={nameSavingId === model.id}
                                    onChange={(e) =>
                                      setNameDrafts((prev) => ({ ...prev, [model.id]: e.target.value }))
                                    }
                                    onBlur={() => commitModelName(model)}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") {
                                        e.currentTarget.blur();
                                      }
                                    }}
                                    className="h-7 px-2 text-xs font-medium"
                                    title="Название модели — отображается в карточке подарка"
                                  />
                                  <div className="flex items-center justify-between text-[10px] text-muted-foreground px-0.5">
                                    {model.chance_locked ? (
                                      <button
                                        type="button"
                                        onClick={() => updateChance.mutate({ layerId: model.id, auto: true })}
                                        className="text-primary hover:underline"
                                        title="Вернуть модель в авто-распределение шансов"
                                      >
                                        зафиксировано · авто
                                      </button>
                                    ) : (
                                      <span>авто</span>
                                    )}
                                    {model.usage_count ? <span>×{model.usage_count}</span> : null}
                                  </div>
                                </div>
                                <div className="flex items-center gap-1.5">
                                  <div className="relative flex-1">
                                    <Input
                                      type="number"
                                      min={0}
                                      max={100}
                                      step={1}
                                      value={draft}
                                      disabled={savingThis || models.length === 1}
                                      onChange={(e) =>
                                        setChanceDrafts((prev) => ({ ...prev, [model.id]: e.target.value }))
                                      }
                                      onBlur={() => commitChance(model)}
                                      onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                          e.currentTarget.blur();
                                        }
                                      }}
                                      className="h-8 pr-7 text-xs text-right tabular-nums"
                                    />
                                    <Percent className="w-3 h-3 absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                                  </div>
                                  {savingThis && <PentagramLoader size="sm" />}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      </div>
    );
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Catalog page
  // ─────────────────────────────────────────────────────────────────────────

  return (
    <div className="space-y-6 max-w-6xl">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">Подарки</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {gifts?.length || 0} всего · {activeGifts} активных · продано {totalSold}
          </p>
        </div>
        <Button onClick={openCreateForm} className="gap-2">
          <Plus className="w-4 h-4" /> Создать подарок
        </Button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Catalog list */}
        <div className="lg:col-span-1 space-y-3">
          <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">Каталог</h2>

          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Поиск..."
              className="pl-9"
            />
          </div>

          {!filteredGifts || filteredGifts.length === 0 ? (
            <Card className="border-dashed">
              <CardContent className="py-12 text-center">
                <Gift className="w-8 h-8 mx-auto text-muted-foreground/30 mb-3" />
                <p className="text-sm text-muted-foreground">
                  {searchQuery ? "Ничего не найдено" : "Нет подарков"}
                </p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-1 max-h-[65vh] overflow-y-auto pr-1">
              {filteredGifts.map((gift) => (
                <button
                  key={gift.id}
                  onClick={() => setSelectedGift(gift)}
                  className={`w-full text-left p-3 rounded-lg border transition-colors flex items-center gap-3 ${
                    selectedGift?.id === gift.id
                      ? "border-primary bg-primary/5"
                      : "border-transparent hover:bg-muted/50"
                  } ${!gift.is_active ? "opacity-50" : ""}`}
                >
                  <div className="w-10 h-10 rounded-lg bg-muted overflow-hidden flex-shrink-0">
                    {gift.image_url && gift.image_url !== "pending" ? (
                      <img src={storageUrl(gift.image_url)} alt="" className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center">
                        <Gift className="w-4 h-4 text-muted-foreground" />
                      </div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium truncate">{gift.name}</p>
                    <p className="text-xs text-muted-foreground">{gift.price} дропсов · {gift.category}</p>
                  </div>
                  {gift.is_upgradable && (
                    <Sparkles className="w-3.5 h-3.5 text-amber-500 flex-shrink-0" />
                  )}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Selected gift detail */}
        <div className="lg:col-span-2 space-y-6">
          {!selectedGift ? (
            <Card className="border-dashed">
              <CardContent className="py-16 text-center">
                <Gift className="w-10 h-10 mx-auto text-muted-foreground/20 mb-3" />
                <p className="text-sm text-muted-foreground">Выберите подарок слева или создайте новый</p>
              </CardContent>
            </Card>
          ) : (
            <>
              <Card>
                <CardContent className="p-5">
                  <div className="flex gap-5">
                    <div className="w-28 h-28 rounded-xl bg-muted/40 overflow-hidden flex-shrink-0 border">
                      {selectedGift.image_url && selectedGift.image_url !== "pending" ? (
                        <img src={storageUrl(selectedGift.image_url)} alt="" className="w-full h-full object-contain p-2" />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center">
                          <Gift className="w-8 h-8 text-muted-foreground" />
                        </div>
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h3 className="text-lg font-bold truncate">{selectedGift.name}</h3>
                          {selectedGift.description && (
                            <p className="text-sm text-muted-foreground mt-0.5">{selectedGift.description}</p>
                          )}
                        </div>
                        <div className="flex gap-1 flex-shrink-0">
                          <Button size="sm" onClick={() => openEditForm(selectedGift)}>Редактировать</Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-destructive hover:text-destructive"
                            onClick={() => deleteGift.mutate(selectedGift.id)}
                          >
                            <Trash2 className="w-4 h-4" />
                          </Button>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 mt-2.5">
                        <Badge variant="secondary">{selectedGift.price} дропсов</Badge>
                        <Badge variant="outline">{selectedGift.category}</Badge>
                        {!selectedGift.is_active && <Badge variant="destructive">Неактивен</Badge>}
                        {selectedGift.is_limited && <Badge variant="outline">Лимит: {selectedGift.max_quantity}</Badge>}
                        {selectedGift.is_upgradable && (
                          <Badge className="bg-amber-500/10 text-amber-600 border-amber-500/20">
                            <Sparkles className="w-3 h-3 mr-1" /> Улучшаемый · {selectedGift.upgrade_cost} дропсов
                          </Badge>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground mt-2">
                        Продано: {selectedGift.sold_count}{selectedGift.is_limited && selectedGift.max_quantity ? ` / ${selectedGift.max_quantity}` : ""}
                      </p>
                    </div>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-3">
                  <div className="flex items-center justify-between gap-2">
                    <CardTitle className="text-base">Модели апгрейда</CardTitle>
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-muted-foreground">{models.length} моделей</span>
                      {selectedGift.is_upgradable
                        ? <Badge className="bg-emerald-500/10 text-emerald-600 border-0 text-xs">Активно</Badge>
                        : <Badge variant="outline" className="text-xs">Не настроено</Badge>
                      }
                    </div>
                  </div>
                </CardHeader>
                <CardContent>
                  {layersLoading ? (
                    <div className="flex justify-center py-4"><PentagramLoader size="sm" /></div>
                  ) : models.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      Модели не добавлены. Нажмите «Редактировать», чтобы загрузить модели и настроить шансы дропа.
                    </p>
                  ) : (
                    <div className="grid grid-cols-3 sm:grid-cols-5 gap-3">
                      {models.map((model) => (
                        <div key={model.id} className="space-y-1.5">
                          <div className="relative aspect-square rounded-lg border bg-muted/30 overflow-hidden">
                            <img
                              src={storageUrl(model.image_url)}
                              alt={model.name || ""}
                              className="w-full h-full object-contain p-1.5"
                            />
                          </div>
                          <div className="flex items-center justify-between text-[11px] text-muted-foreground px-0.5">
                            <span className="truncate">{model.name || "Модель"}</span>
                            <span className="font-medium text-foreground tabular-nums">{model.drop_chance}%</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default GiftAdmin;
