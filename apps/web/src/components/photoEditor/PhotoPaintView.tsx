import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  Brush,
  Check,
  Droplets,
  Eraser,
  Undo2,
  X,
} from "lucide-react";
import {
  canvasToDataUrl,
  drawImageScaled,
  loadImage,
  MAX_EDIT_DIMENSION,
} from "./canvas";
import { bakePaint, blurLayerFor, drawSegment, renderInk } from "./ink";
import { drawTexts, layoutText } from "./textLayout";
import { newId, type Stroke, type StrokeTool, type TextOverlay } from "./types";
import { PhotoTextView } from "./PhotoTextView";
import { VerticalSlider } from "./VerticalSlider";

const STAGE_PAD = 16;
/** The brush slider runs 2..40; the width is scaled to the photo so a stroke
    looks the same on a phone snapshot and on a 2560px export. */
const BRUSH_MIN = 2;
const BRUSH_MAX = 40;
const HISTORY_LIMIT = 30;

const BRUSH_COLORS = [
  "#ffffff",
  "#101014",
  "#e5484d",
  "#f76808",
  "#f5d90a",
  "#30a46c",
  "#00a2c7",
  "#0091ff",
  "#8e4ec6",
  "#d6409f",
];

const TOOLS: { id: StrokeTool; label: string; icon: React.ReactNode }[] = [
  { id: "marker", label: "Маркер", icon: <Brush size={19} /> },
  { id: "arrow", label: "Стрелка", icon: <ArrowUpRight size={19} /> },
  { id: "blur", label: "Размытие", icon: <Droplets size={19} /> },
  { id: "eraser", label: "Ластик", icon: <Eraser size={19} /> },
];

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

type Snapshot = { strokes: Stroke[]; texts: TextOverlay[] };

type TextDrag = {
  id: string;
  startX: number;
  startY: number;
  x: number;
  y: number;
  moved: boolean;
  snapshot: Snapshot;
};

/**
 * Screen 3: drawing and text over the photo.
 *
 * Strokes are vectors (see `ink.ts`), so undo replays the remaining list instead
 * of keeping bitmap snapshots — a 2560px photo would otherwise eat hundreds of
 * megabytes after a dozen strokes. Undo and «Очистить все» only appear once
 * something has actually been drawn.
 */
export function PhotoPaintView({
  src,
  onApply,
  onCancel,
}: {
  src: string;
  onApply: (dataUrl: string) => void;
  onCancel: () => void;
}) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const photoRef = useRef<HTMLCanvasElement | null>(null);
  const inkRef = useRef<HTMLCanvasElement | null>(null);
  const textCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [stageTick, setStageTick] = useState(0);
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [texts, setTexts] = useState<TextOverlay[]>([]);
  const [tool, setTool] = useState<StrokeTool>("marker");
  const [color, setColor] = useState(BRUSH_COLORS[2]);
  const [uiSize, setUiSize] = useState(12);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [editing, setEditing] = useState<TextOverlay | null | undefined>(undefined);
  const [textBackground, setTextBackground] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [canUndo, setCanUndo] = useState(false);

  const historyRef = useRef<Snapshot[]>([]);
  const liveRef = useRef<Stroke | null>(null);
  const blurRef = useRef<HTMLCanvasElement | null>(null);
  const textDragRef = useRef<TextDrag | null>(null);

  const hasChanges = strokes.length > 0 || texts.length > 0;
  // The blur brush covers a wider area than a marker of the same slider value —
  // a hairline blur is invisible and useless for hiding anything.
  const brushPx = Math.max(1, Math.round(uiSize * (size.w / 1080) * (tool === "blur" ? 3.5 : 1)));

  // ── Load the photo into the working canvas ───────────────────────────────
  useEffect(() => {
    let cancelled = false;
    setLoadError(false);
    loadImage(src)
      .then((img) => {
        if (cancelled) return;
        const factor = Math.min(1, MAX_EDIT_DIMENSION / Math.max(img.naturalWidth, img.naturalHeight));
        const width = Math.max(1, Math.round(img.naturalWidth * factor));
        const height = Math.max(1, Math.round(img.naturalHeight * factor));
        const photo = photoRef.current;
        const ink = inkRef.current;
        const textCanvas = textCanvasRef.current;
        if (!photo || !ink || !textCanvas) return;
        photo.width = width;
        photo.height = height;
        const ctx = photo.getContext("2d");
        if (!ctx) return;
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        drawImageScaled(ctx, img, 0, 0, width, height);
        ink.width = width;
        ink.height = height;
        textCanvas.width = width;
        textCanvas.height = height;
        setSize({ w: width, h: height });
        setReady(true);
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [src]);

  // ── Fit into the stage ───────────────────────────────────────────────────
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage || !size.w || !size.h) return;
    const availW = Math.max(60, stage.clientWidth - STAGE_PAD * 2);
    const availH = Math.max(60, stage.clientHeight - STAGE_PAD * 2);
    const factor = Math.min(availW / size.w, availH / size.h);
    setBox({ w: Math.max(1, Math.round(size.w * factor)), h: Math.max(1, Math.round(size.h * factor)) });
  }, [size, stageTick]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setStageTick((value) => value + 1));
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  // ── Text plates live on their own canvas above the ink ───────────────────
  useEffect(() => {
    const canvas = textCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    drawTexts(ctx, texts, canvas.width, canvas.height);
  }, [texts, size.w, size.h]);

  const renderInkNow = useCallback((list: Stroke[]) => {
    const ctx = inkRef.current?.getContext("2d");
    const photo = photoRef.current;
    if (ctx && photo) renderInk(ctx, list, photo);
  }, []);

  const pushHistory = useCallback(() => {
    historyRef.current.push({ strokes: [...strokes], texts: [...texts] });
    if (historyRef.current.length > HISTORY_LIMIT) historyRef.current.shift();
    setCanUndo(true);
  }, [strokes, texts]);

  // ── Drawing ──────────────────────────────────────────────────────────────
  const toImagePoint = (clientX: number, clientY: number) => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect || !rect.width || !rect.height) return null;
    return {
      x: clamp(((clientX - rect.left) / rect.width) * size.w, 0, size.w),
      y: clamp(((clientY - rect.top) / rect.height) * size.h, 0, size.h),
    };
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const point = toImagePoint(event.clientX, event.clientY);
    if (!point) return;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic pointers have no capture target; drawing still works.
    }
    pushHistory();
    const stroke: Stroke = { id: newId("st"), tool, size: brushPx, color, points: [point] };
    liveRef.current = stroke;
    blurRef.current = tool === "blur" && inkRef.current && photoRef.current
      ? blurLayerFor(photoRef.current, inkRef.current, brushPx)
      : null;
    // A tap still leaves a dot.
    const ctx = inkRef.current?.getContext("2d");
    if (ctx) drawSegment(ctx, stroke, point, { x: point.x + 0.01, y: point.y }, blurRef.current);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const stroke = liveRef.current;
    if (!stroke) return;
    const point = toImagePoint(event.clientX, event.clientY);
    if (!point) return;
    const last = stroke.points[stroke.points.length - 1];
    if (Math.hypot(point.x - last.x, point.y - last.y) < 1) return;
    const ctx = inkRef.current?.getContext("2d");
    if (ctx) drawSegment(ctx, stroke, last, point, blurRef.current);
    stroke.points.push(point);
  };

  const finishStroke = () => {
    const stroke = liveRef.current;
    liveRef.current = null;
    blurRef.current = null;
    if (!stroke) return;
    const next = [...strokes, stroke];
    setStrokes(next);
    // Replay with smoothing (and the arrow head) now that the path is final.
    renderInkNow(next);
  };

  const handleUndo = () => {
    const previous = historyRef.current.pop();
    if (!previous) return;
    setStrokes(previous.strokes);
    setTexts(previous.texts);
    renderInkNow(previous.strokes);
    setCanUndo(historyRef.current.length > 0);
  };

  const clearAll = () => {
    if (!hasChanges) return;
    pushHistory();
    setStrokes([]);
    setTexts([]);
    renderInkNow([]);
  };

  // ── Text plates ──────────────────────────────────────────────────────────
  /** Photo + ink + the *other* plates: the one being typed must not appear twice. */
  const makeTextBackground = (excludeId?: string) => {
    const photo = photoRef.current;
    if (!photo) return src;
    const out = document.createElement("canvas");
    out.width = photo.width;
    out.height = photo.height;
    const ctx = out.getContext("2d");
    if (!ctx) return src;
    ctx.drawImage(photo, 0, 0);
    if (inkRef.current) ctx.drawImage(inkRef.current, 0, 0);
    drawTexts(ctx, texts.filter((item) => item.id !== excludeId), out.width, out.height);
    try {
      return out.toDataURL("image/png");
    } catch {
      return src;
    }
  };

  const openTextEditor = (target: TextOverlay | null) => {
    setTextBackground(makeTextBackground(target?.id));
    setEditing(target);
  };

  const commitText = (text: TextOverlay | null) => {
    const current = editing;
    setEditing(undefined);
    if (text) {
      pushHistory();
      setTexts((prev) => (prev.some((item) => item.id === text.id)
        ? prev.map((item) => (item.id === text.id ? text : item))
        : [...prev, text]));
      return;
    }
    if (current) {
      pushHistory();
      setTexts((prev) => prev.filter((item) => item.id !== current.id));
    }
  };

  const startTextDrag = (event: React.PointerEvent<HTMLButtonElement>, text: TextOverlay) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.stopPropagation();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic pointers have no capture target.
    }
    textDragRef.current = {
      id: text.id,
      startX: event.clientX,
      startY: event.clientY,
      x: text.x,
      y: text.y,
      moved: false,
      snapshot: { strokes: [...strokes], texts: [...texts] },
    };
  };

  const moveTextDrag = (event: React.PointerEvent<HTMLButtonElement>) => {
    const drag = textDragRef.current;
    if (!drag) return;
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect || !rect.width) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < 6) return;
      drag.moved = true;
      historyRef.current.push(drag.snapshot);
      if (historyRef.current.length > HISTORY_LIMIT) historyRef.current.shift();
      setCanUndo(true);
    }
    const nx = clamp(drag.x + dx / rect.width, 0, 1);
    const ny = clamp(drag.y + dy / rect.height, 0, 1);
    setTexts((prev) => prev.map((item) => (item.id === drag.id ? { ...item, x: nx, y: ny } : item)));
  };

  const endTextDrag = () => {
    const drag = textDragRef.current;
    textDragRef.current = null;
    if (!drag || drag.moved) return;
    const target = texts.find((item) => item.id === drag.id);
    if (target) openTextEditor(target);
  };

  // ── Export ───────────────────────────────────────────────────────────────
  const handleApply = async () => {
    const photo = photoRef.current;
    if (!photo || busy) return;
    setBusy(true);
    try {
      onApply(await canvasToDataUrl(bakePaint(photo, strokes, texts)));
    } finally {
      setBusy(false);
    }
  };

  const scale = size.w > 0 ? box.w / size.w : 0;

  return (
    <div className="pp-root">
      <header className="pp-head">
        {hasChanges ? (
          <button
            type="button"
            className="pe-round is-ghost"
            onClick={handleUndo}
            disabled={!canUndo}
            aria-label="Отменить"
          >
            <Undo2 size={19} />
          </button>
        ) : (
          <button type="button" className="pe-round is-ghost" onClick={onCancel} aria-label="Назад">
            <ArrowLeft size={19} />
          </button>
        )}
        <span className="pp-title">{tool === "eraser" ? "Ластик" : tool === "blur" ? "Размытие" : "Рисунок"}</span>
        {hasChanges ? (
          <button type="button" className="pp-clear" onClick={clearAll}>
            Очистить все
          </button>
        ) : (
          <span className="pp-head-spacer" aria-hidden="true" />
        )}
      </header>

      <div className="pp-stage" ref={stageRef}>
        {loadError ? (
          <div className="pc-error">Не удалось загрузить изображение</div>
        ) : (
          <div
            ref={wrapRef}
            className="pp-wrap"
            style={{ width: box.w || undefined, height: box.h || undefined }}
          >
            <canvas ref={photoRef} className="pp-canvas" />
            <canvas
              ref={inkRef}
              className="pp-canvas pp-ink"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={finishStroke}
              onPointerCancel={finishStroke}
            />
            <canvas ref={textCanvasRef} className="pp-canvas pp-text-canvas" aria-hidden="true" />

            <div className="pp-text-hits">
              {texts.map((text) => {
                const layout = layoutText(text, size.w);
                return (
                  <button
                    key={text.id}
                    type="button"
                    className="pp-text-hit"
                    aria-label={`Изменить текст: ${text.text.slice(0, 24)}`}
                    style={{
                      left: `${text.x * 100}%`,
                      top: `${text.y * 100}%`,
                      width: layout.width * scale,
                      height: layout.height * scale,
                      transform: `translate(-50%, -50%) rotate(${text.rotation}deg)`,
                    }}
                    onPointerDown={(event) => startTextDrag(event, text)}
                    onPointerMove={moveTextDrag}
                    onPointerUp={endTextDrag}
                    onPointerCancel={endTextDrag}
                  />
                );
              })}
            </div>

            <VerticalSlider
              value={uiSize}
              min={BRUSH_MIN}
              max={BRUSH_MAX}
              onChange={setUiSize}
              label="Толщина пера"
            />
          </div>
        )}
      </div>

      <div className="pp-toolbar">
        {paletteOpen && (
          <div className="pp-palette" role="dialog" aria-label="Палитра">
            {BRUSH_COLORS.map((swatch) => (
              <button
                key={swatch}
                type="button"
                className={`pp-swatch${color === swatch ? " is-active" : ""}`}
                style={{ background: swatch }}
                aria-label={`Цвет ${swatch}`}
                onClick={() => {
                  setColor(swatch);
                  setPaletteOpen(false);
                }}
              />
            ))}
            <label className="pp-swatch pp-swatch-custom" style={{ background: color }} htmlFor="pp-custom-color">
              <input
                id="pp-custom-color"
                type="color"
                value={color}
                onChange={(event) => setColor(event.target.value)}
                aria-label="Свой цвет"
              />
            </label>
          </div>
        )}

        <div className="pp-tools" role="toolbar" aria-label="Инструменты рисования">
          <button
            type="button"
            className={`pp-color-btn${paletteOpen ? " is-open" : ""}`}
            onClick={() => setPaletteOpen((open) => !open)}
            aria-label="Цвет пера"
          >
            <span className="pp-color-dot" style={{ background: color }} />
          </button>
          <span className="pp-divider" aria-hidden="true" />
          {TOOLS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`pp-tool${tool === item.id ? " is-active" : ""}`}
              onClick={() => setTool(item.id)}
              aria-label={item.label}
              aria-pressed={tool === item.id}
            >
              {item.icon}
            </button>
          ))}
        </div>
      </div>

      <div className="pp-bottom">
        <button type="button" className="pp-bottom-btn" onClick={onCancel} aria-label="Закрыть без сохранения">
          <X size={20} />
        </button>
        <div className="pp-tabs" role="tablist" aria-label="Режим">
          <button type="button" className="pp-tab is-active" role="tab" aria-selected="true">
            Рисунок
          </button>
          <button type="button" className="pp-tab" role="tab" aria-selected="false" onClick={() => openTextEditor(null)}>
            Текст
          </button>
        </div>
        <button
          type="button"
          className="pp-bottom-btn is-done"
          onClick={() => void handleApply()}
          disabled={busy || !ready}
          aria-label="Применить рисунок"
        >
          <Check size={20} />
        </button>
      </div>

      {editing !== undefined && (
        <div className="pp-text-layer">
          <PhotoTextView
            imageSrc={textBackground || src}
            imageWidth={size.w}
            imageHeight={size.h}
            initial={editing}
            onCommit={commitText}
            onCancel={() => setEditing(undefined)}
          />
        </div>
      )}
    </div>
  );
}
