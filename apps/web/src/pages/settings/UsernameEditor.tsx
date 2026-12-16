import { useEffect, useId, useMemo, useState } from "react";
import { Check, Plus, X } from "lucide-react";
import { Slider } from "@/components/ui/slider";
import { cn } from "@/lib/utils";
import {
  MAX_GRADIENT_STOPS,
  NAME_MODE_OPTIONS,
  NAME_PRESETS,
  buildNameCss,
  paintPreview,
  parseNameCss,
  samePaint,
  toHexColor,
  type NamePaint,
} from "./namePaint";

interface UsernameEditorProps {
  value: string;
  onChange: (css: string) => void;
  title?: string;
  themeHint?: string;
}

/**
 * Nickname paint studio.
 *
 * Not a preset picker: the model is theme / solid / gradient, and a gradient
 * accepts any 2–5 colours at any angle. Presets at the bottom are just quick
 * starting points; every stop stays editable.
 */
export function UsernameEditor({ value, onChange, title = "Цвет имени", themeHint }: UsernameEditorProps) {
  const paint = useMemo(() => parseNameCss(value), [value]);
  const emit = (next: NamePaint) => onChange(buildNameCss(next));

  const setMode = (mode: NamePaint["mode"]) => {
    if (paint.mode === mode) return;
    if (mode === "theme") {
      emit({ mode: "theme" });
      return;
    }
    if (mode === "solid") {
      const color =
        paint.mode === "solid" ? paint.color : paint.mode === "gradient" ? paint.stops[0] : "#a78bfa";
      emit({ mode: "solid", color });
      return;
    }
    const stops =
      paint.mode === "gradient"
        ? paint.stops
        : [paint.mode === "solid" ? paint.color : "#a78bfa", "#f472b6"];
    emit({ mode: "gradient", angle: paint.mode === "gradient" ? paint.angle : 90, stops });
  };

  return (
    <div className="space-y-6">
      <div>
        <p className="text-sm font-medium">{title}</p>
        {/* Type — flat text tabs with a hairline indicator, no pills */}
        <div className="mt-2 flex gap-6 border-b border-border/60">
        {NAME_MODE_OPTIONS.map((option) => {
          const active = paint.mode === option.id;
          return (
            <button
              key={option.id}
              type="button"
              onClick={() => setMode(option.id)}
              aria-pressed={active}
              className={cn(
                "-mb-px border-b-2 pb-2 pt-1 text-[13px] transition-colors",
                active
                  ? "border-primary font-medium text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {option.label}
            </button>
          );
        })}
        </div>
      </div>

      {paint.mode === "theme" && (
        <p className="text-xs leading-relaxed text-muted-foreground">
          {themeHint ?? "Имя наследует цвет текста темы — по умолчанию так во всём приложении."}
        </p>
      )}

      {paint.mode === "solid" && (
        <ColorField color={paint.color} onChange={(color) => emit({ mode: "solid", color })} />
      )}

      {paint.mode === "gradient" && (
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <span className="w-8 shrink-0 text-xs text-muted-foreground">Угол</span>
            <Slider
              value={[paint.angle]}
              onValueChange={([angle]) => emit({ ...paint, angle })}
              min={0}
              max={360}
              step={1}
              aria-label="Угол градиента"
              className="flex-1"
            />
            <span className="w-9 shrink-0 text-right font-mono text-xs tabular-nums text-muted-foreground">
              {paint.angle}°
            </span>
          </div>

          <div
            className="h-1.5 w-full"
            style={{ backgroundImage: `linear-gradient(90deg, ${paint.stops.join(", ")})` }}
            aria-hidden="true"
          />

          <div>
            {paint.stops.map((stop, index) => (
              <ColorField
                key={index}
                color={stop}
                onChange={(color) =>
                  emit({
                    ...paint,
                    stops: paint.stops.map((current, i) => (i === index ? color : current)),
                  })
                }
                onRemove={
                  paint.stops.length > 2
                    ? () => emit({ ...paint, stops: paint.stops.filter((_, i) => i !== index) })
                    : undefined
                }
              />
            ))}
          </div>

          {paint.stops.length < MAX_GRADIENT_STOPS && (
            <button
              type="button"
              onClick={() =>
                emit({
                  ...paint,
                  stops: [...paint.stops, paint.stops[paint.stops.length - 1] ?? "#f472b6"],
                })
              }
              className="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              <Plus className="h-3.5 w-3.5" />
              Добавить цвет
            </button>
          )}
        </div>
      )}

      <div>
        <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
          Готовые
        </p>
        <div className="mt-2.5 flex flex-wrap gap-3">
          {NAME_PRESETS.map((preset) => {
            const active = samePaint(paint, preset.paint);
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => emit(preset.paint)}
                aria-label={preset.label}
                title={preset.label}
                aria-pressed={active}
                className={cn(
                  "relative h-8 w-8 rounded-full ring-1 ring-inset ring-black/15 transition-shadow",
                  active && "ring-2 ring-primary ring-offset-2 ring-offset-background",
                )}
                style={{ background: paintPreview(preset.paint) }}
              >
                {active && <Check className="absolute inset-0 m-auto h-3.5 w-3.5 text-white drop-shadow" />}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** One colour: a round swatch (native picker) + a bare hex field. */
function ColorField({
  color,
  onChange,
  onRemove,
}: {
  color: string;
  onChange: (color: string) => void;
  onRemove?: () => void;
}) {
  const [text, setText] = useState(color);
  const inputId = useId();

  // Presets, undo/redo and external edits reset the field.
  useEffect(() => setText(color), [color]);

  const commitText = () => {
    const hex = toHexColor(text);
    if (hex) onChange(hex);
    else setText(color);
  };

  return (
    <div className="flex items-center gap-3 border-b border-border/40 py-2.5 last:border-b-0">
      <label
        htmlFor={inputId}
        className="relative h-7 w-7 shrink-0 cursor-pointer overflow-hidden rounded-full ring-1 ring-inset ring-black/15"
      >
        <span className="absolute inset-0" style={{ backgroundColor: color }} aria-hidden="true" />
        <input
          id={inputId}
          type="color"
          value={color}
          onChange={(event) => onChange(event.target.value)}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          aria-label="Выбрать цвет"
        />
      </label>
      <input
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          const hex = toHexColor(event.target.value);
          if (hex) onChange(hex);
        }}
        onBlur={commitText}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
        spellCheck={false}
        autoComplete="off"
        aria-label="Цвет в HEX"
        placeholder="#000000"
        className="min-w-0 flex-1 bg-transparent py-1 font-mono text-sm uppercase tracking-wide outline-none placeholder:text-muted-foreground/50"
      />
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label="Удалить цвет"
          className="grid h-7 w-7 shrink-0 place-items-center text-muted-foreground transition-colors hover:text-destructive"
        >
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}
