import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AlignCenter, AlignLeft, AlignRight, ChevronLeft, ChevronRight } from "lucide-react";
import { fontFamily, layoutText, TEXT_FONTS, TEXT_STYLES } from "./textLayout";
import { newId, type TextAlign, type TextFont, type TextOverlay, type TextStyle } from "./types";
import { VerticalSlider } from "./VerticalSlider";

const TEXT_COLORS = ["#ffffff", "#101014", "#e5484d", "#f76808", "#f5d90a", "#30a46c", "#00a2c7", "#0091ff", "#8e4ec6", "#d6409f"];
const PLATE_COLORS = ["#ffffff", "#101014", "#e5484d", "#f76808", "#f5d90a", "#30a46c", "#00a2c7", "#0091ff", "#8e4ec6", "#d6409f"];

const ALIGN_ORDER: TextAlign[] = ["center", "left", "right"];

/**
 * Screen 4: the text plate editor.
 *
 * The input itself sits on the photo, styled exactly like the exported plate
 * (same font stack, same padding, same line height), so what the reader types is
 * what gets baked. The settings capsule below mirrors Telegram's: colour,
 * alignment, letter style and font.
 */
export function PhotoTextView({
  imageSrc,
  imageWidth,
  imageHeight,
  initial,
  onCommit,
  onCancel,
}: {
  imageSrc: string;
  imageWidth: number;
  imageHeight: number;
  initial: TextOverlay | null;
  onCommit: (text: TextOverlay | null) => void;
  onCancel: () => void;
}) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const fieldRef = useRef<HTMLTextAreaElement | null>(null);

  const [value, setValue] = useState(initial?.text ?? "");
  const [color, setColor] = useState(initial?.color ?? "#ffffff");
  const [background, setBackground] = useState(initial?.background ?? "#101014");
  const [style, setStyle] = useState<TextStyle>(initial?.style ?? "outline");
  const [align, setAlign] = useState<TextAlign>(initial?.align ?? "center");
  const [font, setFont] = useState<TextFont>(initial?.font ?? "inter");
  const [sizePct, setSizePct] = useState(() => {
    const base = imageWidth > 0 ? imageWidth : 1000;
    const initialPct = initial ? Math.round((initial.size / base) * 100) : 7;
    return Math.max(2, Math.min(16, initialPct));
  });
  const [palette, setPalette] = useState<"text" | "plate" | null>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });

  const size = Math.max(8, (imageWidth * sizePct) / 100);
  const scale = box.w > 0 && imageWidth > 0 ? box.w / imageWidth : 0;

  // Fit the photo into the stage; the text is scaled by the same factor, so the
  // preview keeps the exported proportions.
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage || !imageWidth || !imageHeight) return;
    const compute = () => {
      const availW = Math.max(60, stage.clientWidth - 24);
      const availH = Math.max(60, stage.clientHeight - 24);
      const factor = Math.min(availW / imageWidth, availH / imageHeight);
      setBox({
        w: Math.max(1, Math.round(imageWidth * factor)),
        h: Math.max(1, Math.round(imageHeight * factor)),
      });
    };
    compute();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(compute);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [imageWidth, imageHeight]);

  useEffect(() => {
    const field = fieldRef.current;
    if (!field) return;
    field.focus({ preventScroll: true });
    const end = field.value.length;
    field.setSelectionRange(end, end);
  }, []);

  // Grow the field with its content, like the composer.
  useEffect(() => {
    const field = fieldRef.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
  }, [value, sizePct, box.w, style, font]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onCancel]);

  const fieldStyle = useMemo<React.CSSProperties>(() => {
    const fontSize = Math.max(10, size * scale);
    const base: React.CSSProperties = {
      fontFamily: fontFamily(font),
      fontSize,
      fontWeight: 700,
      lineHeight: 1.24,
      color,
      textAlign: align,
      padding: `${size * (style === "plate" ? 0.26 : 0.1) * scale}px ${size * (style === "plate" ? 0.42 : 0.14) * scale}px`,
      borderRadius: style === "plate" ? Math.max(6, fontSize * 0.3) : 0,
      background: style === "plate" ? background : "transparent",
      maxWidth: box.w > 0 ? box.w * 0.82 : undefined,
    };
    if (style === "outline") {
      return {
        ...base,
        WebkitTextStrokeWidth: Math.max(1, fontSize * 0.18),
        WebkitTextStrokeColor: background,
        paintOrder: "stroke fill",
      } as React.CSSProperties;
    }
    if (style === "plain") {
      return { ...base, textShadow: "0 2px 10px rgba(0, 0, 0, 0.6)" };
    }
    return base;
  }, [align, background, box.w, color, font, scale, size, style]);

  /**
   * Width of the plate, measured with the same routine that bakes it. Without
   * this the field would stretch to the whole photo and the dashed frame would
   * not hug the words the way Telegram's does.
   */
  const plateWidth = useMemo(() => {
    if (scale <= 0) return undefined;
    const measured = layoutText(
      {
        id: "draft",
        text: value || "Введите текст",
        x: 0.5,
        y: 0.5,
        size,
        rotation: 0,
        color,
        background,
        style,
        align,
        font,
      },
      imageWidth,
    );
    return Math.max(size * scale * 2, measured.width * scale + size * scale * 0.4);
  }, [align, background, color, font, imageWidth, scale, size, style, value]);

  const cycleAlign = () => {
    const index = ALIGN_ORDER.indexOf(align);
    setAlign(ALIGN_ORDER[(index + 1) % ALIGN_ORDER.length]);
  };

  const cycleStyle = () => {
    const index = TEXT_STYLES.findIndex((item) => item.id === style);
    const next = TEXT_STYLES[(index + 1) % TEXT_STYLES.length].id;
    // Swap the two colours when moving between a plate and outlined letters so
    // the result stays readable without a second trip to the palette.
    if (next !== "plain" && style !== "plain") {
      setColor(background);
      setBackground(color);
    }
    setStyle(next);
  };

  const shiftFont = (delta: number) => {
    const index = TEXT_FONTS.findIndex((item) => item.id === font);
    const next = (index + delta + TEXT_FONTS.length) % TEXT_FONTS.length;
    setFont(TEXT_FONTS[next].id);
  };

  const commit = () => {
    const text = value.trim();
    if (!text) {
      onCommit(null);
      return;
    }
    onCommit({
      id: initial?.id ?? newId("txt"),
      text,
      x: initial?.x ?? 0.5,
      y: initial?.y ?? 0.5,
      size,
      rotation: initial?.rotation ?? 0,
      color,
      background,
      style,
      align,
      font,
    });
  };

  const alignIcon = align === "left" ? <AlignLeft size={19} /> : align === "right" ? <AlignRight size={19} /> : <AlignCenter size={19} />;
  const fontLabel = TEXT_FONTS.find((item) => item.id === font)?.label ?? "Inter";

  return (
    <div className="pt-root">
      <header className="pt-head">
        <button
          type="button"
          className="pt-head-btn"
          onClick={() => setValue("")}
          disabled={!value}
        >
          Очистить
        </button>
        <span className="pt-title">Текст</span>
        <button type="button" className="pt-head-btn is-done" onClick={commit}>
          Готово
        </button>
      </header>

      <div className="pt-stage" ref={stageRef}>
        <div className="pt-photo" style={{ width: box.w || undefined, height: box.h || undefined }}>
          <img className="pt-photo-img" src={imageSrc} alt="" draggable={false} />
          <div className="pt-veil" aria-hidden="true" />

          <div className="pt-plate-wrap">
            <div className="pt-plate" style={{ ...fieldStyle, width: plateWidth }}>
              <textarea
                ref={fieldRef}
                className="pt-field"
                rows={1}
                value={value}
                placeholder="Введите текст"
                style={{ ...fieldStyle, padding: 0, background: "transparent", maxWidth: "100%" }}
                onChange={(event) => setValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    commit();
                  }
                }}
              />
            </div>
            <span className="pt-grip pt-grip-left" aria-hidden="true" />
            <span className="pt-grip pt-grip-right" aria-hidden="true" />
          </div>
        </div>
      </div>

      <div className="pt-controls">
        <VerticalSlider
          value={sizePct}
          min={2}
          max={16}
          onChange={setSizePct}
          label="Размер текста"
          format={(value) => `${value}`}
        />

        <div className="pt-capsule-wrap">
          {palette && (
            <div className="pt-palette" role="dialog" aria-label="Палитра">
              {(palette === "text" ? TEXT_COLORS : PLATE_COLORS).map((swatch) => (
                <button
                  key={swatch}
                  type="button"
                  className="pt-swatch"
                  style={{ background: swatch }}
                  aria-label={`Цвет ${swatch}`}
                  onClick={() => {
                    if (palette === "text") setColor(swatch);
                    else setBackground(swatch);
                    setPalette(null);
                  }}
                />
              ))}
              <label
                className="pt-swatch pt-swatch-custom"
                style={{ background: palette === "text" ? color : background }}
                htmlFor="pt-custom-color"
              >
                <input
                  id="pt-custom-color"
                  type="color"
                  value={palette === "text" ? color : background}
                  aria-label="Свой цвет"
                  onChange={(event) => {
                    if (palette === "text") setColor(event.target.value);
                    else setBackground(event.target.value);
                  }}
                />
              </label>
            </div>
          )}

          <div className="pt-capsule">
            <button
              type="button"
              className={`pt-color-btn${palette === "text" ? " is-open" : ""}`}
              onClick={() => setPalette(palette === "text" ? null : "text")}
              aria-label="Цвет текста"
            >
              <span className="pt-color-dot" style={{ background: color }} />
            </button>

            {style !== "plain" && (
              <button
                type="button"
                className={`pt-color-btn is-plate${palette === "plate" ? " is-open" : ""}`}
                onClick={() => setPalette(palette === "plate" ? null : "plate")}
                aria-label="Цвет плашки"
              >
                <span className="pt-color-dot" style={{ background }} />
              </button>
            )}

            <button type="button" className="pt-tool" onClick={cycleAlign} aria-label="Выравнивание">
              {alignIcon}
            </button>

            <button type="button" className="pt-tool pt-style-btn" onClick={cycleStyle} aria-label="Стиль текста">
              <span className={`pt-style-glyph is-${style}`}>A</span>
            </button>

            <div className="pt-font">
              <button type="button" className="pt-font-arrow" onClick={() => shiftFont(-1)} aria-label="Предыдущий шрифт">
                <ChevronLeft size={15} />
              </button>
              <span className="pt-font-label">{fontLabel}</span>
              <button type="button" className="pt-font-arrow" onClick={() => shiftFont(1)} aria-label="Следующий шрифт">
                <ChevronRight size={15} />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
