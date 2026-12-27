import { Children, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Dots navigation shared by the read-view carousel and the editor NodeView.
 * Each dot is a real button with an enlarged hit area so it stays tappable on
 * mobile while the visible indicator remains a slim pill.
 */
export function MediaCarouselDots({
  count,
  index,
  onSelect,
  className,
}: {
  count: number;
  index: number;
  onSelect: (index: number) => void;
  className?: string;
}) {
  if (count <= 1) return null;
  return (
    <div
      className={cn("media-carousel-dots", className)}
      role="tablist"
      aria-label="Фото в галерее"
    >
      {Array.from({ length: count }, (_, i) => (
        <button
          key={i}
          type="button"
          role="tab"
          aria-selected={i === index}
          aria-label={`Фото ${i + 1} из ${count}`}
          className={cn("media-carousel-dot", i === index && "is-active")}
          onClick={(event) => {
            event.stopPropagation();
            onSelect(i);
          }}
        />
      ))}
    </div>
  );
}

function scrollCarouselTo(track: HTMLElement, index: number) {
  const target = index * track.clientWidth;
  const reduceMotion =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (typeof track.scrollTo === "function") {
    track.scrollTo({ left: target, behavior: reduceMotion ? "auto" : "smooth" });
  } else {
    track.scrollLeft = target;
  }
}

/**
 * Read-view media carousel: one item fills the track width, native horizontal
 * scroll-snap handles swipe/trackpad paging (with the scrollbar hidden), and
 * dots below show the count + current position. Each slide stays mounted so
 * videos/lightbox attachments keep working exactly like before.
 */
export function MediaCarousel({ children }: { children: ReactNode }) {
  const slides = Children.toArray(children).filter(Boolean);
  const count = slides.length;
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [index, setIndex] = useState(0);
  const [trackHeight, setTrackHeight] = useState<number | null>(null);
  const indexRef = useRef(0);
  indexRef.current = index;

  const select = useCallback(
    (next: number) => {
      if (count <= 0) return;
      const clamped = Math.max(0, Math.min(count - 1, next));
      setIndex(clamped);
      const track = trackRef.current;
      if (track) scrollCarouselTo(track, clamped);
    },
    [count],
  );

  // Keep the scroll viewport sized to the ACTIVE slide only. A flex/scroll
  // track otherwise takes the tallest photo's height, leaving a huge empty
  // gap under shorter photos while the dots sit far below the picture.
  const measureActiveSlide = useCallback((slideIndex: number) => {
    const track = trackRef.current;
    const slide = track?.children[slideIndex] as HTMLElement | undefined;
    if (!slide) return;
    const height = slide.getBoundingClientRect().height;
    if (height > 0) {
      setTrackHeight((prev) => (prev === height ? prev : height));
    }
  }, []);

  useEffect(() => {
    measureActiveSlide(index);
  }, [index, count, measureActiveSlide]);

  useEffect(() => {
    const track = trackRef.current;
    if (!track || count <= 1) return;
    const onScroll = () => {
      const width = track.clientWidth || 1;
      const next = Math.max(
        0,
        Math.min(count - 1, Math.round(track.scrollLeft / width)),
      );
      setIndex((prev) => (prev === next ? prev : next));
    };
    track.addEventListener("scroll", onScroll, { passive: true });
    return () => track.removeEventListener("scroll", onScroll);
  }, [count]);

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    let lastWidth = track.clientWidth;
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            const width = track.clientWidth;
            if (width > 0 && width !== lastWidth) {
              lastWidth = width;
              track.scrollLeft = indexRef.current * width;
            }
            measureActiveSlide(indexRef.current);
          })
        : null;
    if (observer) {
      observer.observe(track);
      Array.from(track.children).forEach((child) => observer.observe(child));
    }
    return () => observer?.disconnect();
  }, [count, measureActiveSlide]);

  useEffect(() => {
    if (index > Math.max(0, count - 1)) setIndex(0);
  }, [count, index]);

  if (count === 0) return null;

  return (
    <div
      className="media-carousel"
      data-media-carousel="true"
      aria-roledescription="карусель"
    >
      <div
        ref={trackRef}
        className="media-group media-group--carousel"
        data-media-group="true"
        style={trackHeight ? { height: `${trackHeight}px` } : undefined}
      >
        {slides.map((slide, i) => (
          <div
            key={i}
            className="media-carousel-slide"
            data-carousel-slide={i}
            role="group"
            aria-roledescription="слайд"
            aria-label={`${i + 1} из ${count}`}
          >
            {slide}
          </div>
        ))}
      </div>
      <MediaCarouselDots count={count} index={index} onSelect={select} />
    </div>
  );
}
