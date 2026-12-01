import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, ChevronDown, FlipHorizontal, RotateCw, Undo2 } from "lucide-react";
import { canvasToDataUrl, cropCanvas, loadImage, MAX_EDIT_DIMENSION, renderOriented } from "./canvas";
import { FULL_CROP, type CropState } from "./types";

/** Preview resolution of the interactive canvas; the bake runs at full size. */
const PREVIEW_MAX = 1400;
/** Breathing room between the photo and the screen edge, in CSS px. */
const STAGE_PAD = 22;
const MIN_BOX = 56;
const EPSILON = 0.004;

const ASPECTS: { id: string; label: string; ratio: number | null }[] = [
  { id: "free", label: "Свободно", ratio: null },
  { id: "1:1", label: "1:1", ratio: 1 },
  { id: "4:3", label: "4:3", ratio: 4 / 3 },
  { id: "3:4", label: "3:4", ratio: 3 / 4 },
  { id: "16:9", label: "16:9", ratio: 16 / 9 },
  { id: "9:16", label: "9:16", ratio: 9 / 16 },
];

type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
const HANDLES: Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

type Box = { x: number; y: number; w: number; h: number };
type Drag = { kind: Handle | "move"; startX: number; startY: number; start: Box };

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** Resize a display-space crop box while dragging one grip. */
function resizeBox(start: Box, handle: Handle, nx: number, ny: number, ratio: number | null, bounds: Box): Box {
  let left = start.x;
  let top = start.y;
  let right = start.x + start.w;
  let bottom = start.y + start.h;

  const fixedX = handle.includes("w") ? right : left;
  const fixedY = handle.includes("n") ? bottom : top;
  let w = Math.abs(nx - fixedX);
  let h = Math.abs(ny - fixedY);

  if (ratio) {
    if (handle === "e" || handle === "w") h = w / ratio;
    else if (handle === "n" || handle === "s") w = h * ratio;
    else if (w / Math.max(1, h) > ratio) w = h * ratio;
    else h = w / ratio;
  }
  w = Math.max(MIN_BOX, w);
  h = Math.max(MIN_BOX, h);

  if (handle.includes("w")) left = fixedX - w;
  else if (handle.includes("e")) right = fixedX + w;
  if (handle.includes("n")) top = fixedY - h;
  else if (handle.includes("s")) bottom = fixedY + h;

  if (handle.includes("w")) {
    left = clamp(left, 0, fixedX - MIN_BOX);
    right = fixedX;
  }
  if (handle.includes("e")) {
    right = clamp(right, fixedX + MIN_BOX, bounds.w);
    left = fixedX;
  }
  if (handle.includes("n")) {
    top = clamp(top, 0, fixedY - MIN_BOX);
    bottom = fixedY;
  }
  if (handle.includes("s")) {
    bottom = clamp(bottom, fixedY + MIN_BOX, bounds.h);
    top = fixedY;
  }

  // Re-fit the secondary axis after clamping so the locked ratio survives.
  if (ratio) {
    const cw = right - left;
    const ch = bottom - top;
    if (cw / Math.max(1, ch) > ratio) {
      const nextW = ch * ratio;
      if (handle.includes("w")) left = right - nextW;
      else if (handle.includes("e")) right = left + nextW;
    } else {
      const nextH = cw / ratio;
      if (handle.includes("n")) top = bottom - nextH;
      else if (handle.includes("s")) bottom = top + nextH;
    }
  }

  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** Largest box with `ratio` that fits `bounds`, centred on the current one. */
function fitAspect(box: Box, ratio: number, bounds: Box): Box {
  let w = bounds.w;
  let h = bounds.h;
  if (ratio >= 1) {
    h = w / ratio;
    if (h > bounds.h) {
      h = bounds.h;
      w = h * ratio;
    }
  } else {
    w = h * ratio;
    if (w > bounds.w) {
      w = bounds.w;
      h = w / ratio;
    }
  }
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  return {
    x: clamp(cx - w / 2, 0, bounds.w - w),
    y: clamp(cy - h / 2, 0, bounds.h - h),
    w,
    h,
  };
}

/**
 * Screen 2: crop, straighten and flip.
 *
 * The photo is deliberately inset from the screen edges — a grip that sits on
 * the very edge of a phone is a grip you cannot grab. The angle ruler scrolls
 * under a fixed centre mark (Telegram's own model), and every change is
 * previewed on a reduced-resolution canvas while «Обрезать» bakes the real
 * pixels once.
 */
export function PhotoCropView({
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
  const previewRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const rulerDragRef = useRef<{ startX: number; startAngle: number } | null>(null);

  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [angle, setAngle] = useState(0);
  const [rotate90, setRotate90] = useState(0);
  const [mirror, setMirror] = useState(false);
  const [aspect, setAspect] = useState("free");
  const [aspectOpen, setAspectOpen] = useState(false);
  const [crop, setCrop] = useState<CropState>(FULL_CROP);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [version, setVersion] = useState(0);
  const [stageTick, setStageTick] = useState(0);
  const [busy, setBusy] = useState(false);

  const ratio = ASPECTS.find((item) => item.id === aspect)?.ratio ?? null;
  const changed = angle !== 0
    || rotate90 % 4 !== 0
    || mirror
    || crop.x > EPSILON
    || crop.y > EPSILON
    || crop.w < 1 - EPSILON
    || crop.h < 1 - EPSILON;

  // ── Load once ────────────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    setLoadError(false);
    loadImage(src)
      .then((img) => {
        if (cancelled) return;
        imgRef.current = img;
        setReady(true);
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [src]);

  // ── Preview render (reduced resolution, same geometry as the bake) ───────
  useEffect(() => {
    const img = imgRef.current;
    const canvas = previewRef.current;
    if (!ready || !img || !canvas) return;
    const preview = renderOriented(img, { angle, rotate90, mirror }, PREVIEW_MAX);
    canvas.width = preview.width;
    canvas.height = preview.height;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(preview, 0, 0);
    }
    setVersion((value) => value + 1);
  }, [ready, angle, rotate90, mirror]);

  // ── Fit the photo into the stage (inset by STAGE_PAD) ────────────────────
  useLayoutEffect(() => {
    const stage = stageRef.current;
    const canvas = previewRef.current;
    if (!stage || !canvas || !canvas.width || !canvas.height) return;
    const availW = Math.max(60, stage.clientWidth - STAGE_PAD * 2);
    const availH = Math.max(60, stage.clientHeight - STAGE_PAD * 2);
    const scale = Math.min(availW / canvas.width, availH / canvas.height);
    setBox({
      w: Math.max(1, Math.round(canvas.width * scale)),
      h: Math.max(1, Math.round(canvas.height * scale)),
    });
  }, [version, stageTick]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setStageTick((value) => value + 1));
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  // ── Crop window ──────────────────────────────────────────────────────────
  const boxPx: Box = {
    x: crop.x * box.w,
    y: crop.y * box.h,
    w: crop.w * box.w,
    h: crop.h * box.h,
  };

  const localPoint = useCallback((clientX: number, clientY: number) => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect) return null;
    return { x: clientX - rect.left, y: clientY - rect.top };
  }, []);

  const hitHandle = (x: number, y: number, target: Box): Handle | null => {
    const half = 26;
    const midX = target.x + target.w / 2;
    const midY = target.y + target.h / 2;
    const zones: { id: Handle; cx: number; cy: number }[] = [
      { id: "nw", cx: target.x, cy: target.y },
      { id: "ne", cx: target.x + target.w, cy: target.y },
      { id: "se", cx: target.x + target.w, cy: target.y + target.h },
      { id: "sw", cx: target.x, cy: target.y + target.h },
      { id: "n", cx: midX, cy: target.y },
      { id: "s", cx: midX, cy: target.y + target.h },
      { id: "w", cx: target.x, cy: midY },
      { id: "e", cx: target.x + target.w, cy: midY },
    ];
    for (const zone of zones) {
      if (Math.abs(x - zone.cx) <= half && Math.abs(y - zone.cy) <= half) return zone.id;
    }
    return null;
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (box.w <= 0 || box.h <= 0) return;
    const point = localPoint(event.clientX, event.clientY);
    if (!point) return;
    const handle = hitHandle(point.x, point.y, boxPx);
    const inside = point.x >= boxPx.x
      && point.x <= boxPx.x + boxPx.w
      && point.y >= boxPx.y
      && point.y <= boxPx.y + boxPx.h;
    if (!handle && !inside) return;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // A synthetic pointer (tests) has no capture target; the drag still works.
    }
    dragRef.current = { kind: handle ?? "move", startX: point.x, startY: point.y, start: boxPx };
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const point = localPoint(event.clientX, event.clientY);
    if (!point) return;

    if (drag.kind === "move") {
      const x = clamp(drag.start.x + (point.x - drag.startX), 0, box.w - drag.start.w);
      const y = clamp(drag.start.y + (point.y - drag.startY), 0, box.h - drag.start.h);
      setCrop({ x: x / box.w, y: y / box.h, w: drag.start.w / box.w, h: drag.start.h / box.h });
      return;
    }
    const next = resizeBox(drag.start, drag.kind, point.x, point.y, ratio, { x: 0, y: 0, w: box.w, h: box.h });
    setCrop({
      x: next.x / box.w,
      y: next.y / box.h,
      w: next.w / box.w,
      h: next.h / box.h,
    });
  };

  const endDrag = () => {
    dragRef.current = null;
  };

  const applyAspect = (id: string) => {
    setAspect(id);
    setAspectOpen(false);
    const next = ASPECTS.find((item) => item.id === id)?.ratio;
    if (!next || box.w <= 0) {
      setCrop(FULL_CROP);
      return;
    }
    const fitted = fitAspect(boxPx, next, { x: 0, y: 0, w: box.w, h: box.h });
    setCrop({ x: fitted.x / box.w, y: fitted.y / box.h, w: fitted.w / box.w, h: fitted.h / box.h });
  };

  // ── Angle ruler ──────────────────────────────────────────────────────────
  const handleRulerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // See handlePointerDown.
    }
    rulerDragRef.current = { startX: event.clientX, startAngle: angle };
  };

  const handleRulerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = rulerDragRef.current;
    if (!drag) return;
    const width = event.currentTarget.clientWidth || 320;
    const next = clamp(drag.startAngle + ((event.clientX - drag.startX) / width) * 90, -45, 45);
    setAngle(Math.abs(next) < 0.6 ? 0 : Math.round(next * 10) / 10);
  };

  const handleRulerUp = () => {
    rulerDragRef.current = null;
  };

  const resetAll = () => {
    setAngle(0);
    setRotate90(0);
    setMirror(false);
    setAspect("free");
    setCrop(FULL_CROP);
  };

  // ── Apply ────────────────────────────────────────────────────────────────
  const handleApply = async () => {
    const img = imgRef.current;
    if (!img || busy) return;
    setBusy(true);
    try {
      const rotated = renderOriented(img, { angle, rotate90, mirror }, MAX_EDIT_DIMENSION);
      const target: Box = {
        x: crop.x * rotated.width,
        y: crop.y * rotated.height,
        w: crop.w * rotated.width,
        h: crop.h * rotated.height,
      };
      const isFull = target.x < 0.5
        && target.y < 0.5
        && target.w >= rotated.width - 0.5
        && target.h >= rotated.height - 0.5;
      const out = isFull ? rotated : cropCanvas(rotated, target);
      onApply(await canvasToDataUrl(out));
    } finally {
      setBusy(false);
    }
  };

  const angleLabel = `${angle.toFixed(1).replace(".", ",")}°`;

  return (
    <div className="pc-root">
      <header className="pc-head">
        <button type="button" className="pe-round" onClick={onCancel} aria-label="Назад">
          <ArrowLeft size={20} />
        </button>
        <span className="pc-title">Кадрирование</span>
        <div className="pc-head-actions">
          {changed && (
            <button type="button" className="pe-round is-ghost" onClick={resetAll} aria-label="Сбросить">
              <Undo2 size={17} />
            </button>
          )}
          <div className="pc-aspect-wrap">
            <button
              type="button"
              className={`pc-aspect-btn${aspectOpen ? " is-open" : ""}`}
              onClick={() => setAspectOpen((open) => !open)}
              aria-haspopup="menu"
              aria-expanded={aspectOpen}
              aria-label="Пропорции кадра"
            >
              <span>{ASPECTS.find((item) => item.id === aspect)?.label ?? "Свободно"}</span>
              <ChevronDown size={13} />
            </button>
            {aspectOpen && (
              <div className="pc-aspect-menu" role="menu">
                {ASPECTS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={aspect === item.id}
                    className={`pc-aspect-option${aspect === item.id ? " is-active" : ""}`}
                    onClick={() => applyAspect(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </header>

      <div className="pc-stage" ref={stageRef}>
        {loadError ? (
          <div className="pc-error">Не удалось загрузить изображение</div>
        ) : (
          <div
            ref={wrapRef}
            className="pc-fit"
            style={{ width: box.w || undefined, height: box.h || undefined }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          >
            <canvas ref={previewRef} className="pc-canvas" />
            {box.w > 0 && (
              <>
                <div
                  className="pc-shade"
                  style={{ left: boxPx.x, top: boxPx.y, width: boxPx.w, height: boxPx.h }}
                />
                <div
                  className="pc-frame"
                  style={{ left: boxPx.x, top: boxPx.y, width: boxPx.w, height: boxPx.h }}
                >
                  <div className="pc-grid" aria-hidden="true" />
                  {HANDLES.map((handle) => (
                    <span key={handle} className={`pc-grip pc-grip-${handle}`} aria-hidden="true" />
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      <footer className="pc-foot">
        <div className="pc-angle-row">
          <button
            type="button"
            className={`pc-side-btn${mirror ? " is-active" : ""}`}
            onClick={() => setMirror((value) => !value)}
            aria-label="Отзеркалить"
            aria-pressed={mirror}
          >
            <FlipHorizontal size={20} />
          </button>

          <div className="pc-ruler-wrap">
            <span className="pc-angle-value">{angleLabel}</span>
            <div
              className="pc-ruler"
              role="slider"
              tabIndex={0}
              aria-label="Наклон"
              aria-valuemin={-45}
              aria-valuemax={45}
              aria-valuenow={Math.round(angle)}
              onPointerDown={handleRulerDown}
              onPointerMove={handleRulerMove}
              onPointerUp={handleRulerUp}
              onPointerCancel={handleRulerUp}
              onKeyDown={(event) => {
                if (event.key === "ArrowLeft") setAngle((value) => clamp(value - 0.5, -45, 45));
                if (event.key === "ArrowRight") setAngle((value) => clamp(value + 0.5, -45, 45));
              }}
            >
              <div className="pc-ruler-ticks" style={{ transform: `translateX(${-angle * 3}px)` }} aria-hidden="true" />
              <div className="pc-ruler-mark" aria-hidden="true" />
            </div>
          </div>

          <button
            type="button"
            className="pc-side-btn"
            onClick={() => setRotate90((value) => (value + 1) % 4)}
            aria-label="Повернуть на 90 градусов"
          >
            <RotateCw size={20} />
          </button>
        </div>

        <div className="pc-actions">
          <button type="button" className="pc-cancel" onClick={onCancel}>
            Отмена
          </button>
          <button
            type="button"
            className="pc-apply"
            onClick={() => void handleApply()}
            disabled={busy || !changed}
          >
            {busy ? "Обработка…" : "Обрезать"}
          </button>
        </div>
      </footer>
    </div>
  );
}
