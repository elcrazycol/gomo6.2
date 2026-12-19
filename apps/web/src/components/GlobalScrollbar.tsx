import { useEffect, useRef } from "react";

/**
 * Site-wide custom page scrollbar.
 *
 * The native root scrollbar is hidden in index.css; this fixed overlay draws a
 * slim pastel rainbow strip that tracks the document scroll, appears while
 * scrolling and fades out smoothly after scrolling stops.
 */
export const GlobalScrollbar = () => {
  const trackRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const track = trackRef.current;
    const thumb = thumbRef.current;
    if (!track || !thumb) return;

    let hideTimer: number | null = null;
    let rafId: number | null = null;
    let active = false;

    const raf = (cb: FrameRequestCallback): number =>
      typeof window.requestAnimationFrame === "function"
        ? window.requestAnimationFrame(cb)
        : window.setTimeout(() => cb(performance.now()), 16);
    const caf = (id: number) => {
      if (typeof window.cancelAnimationFrame === "function") window.cancelAnimationFrame(id);
      else window.clearTimeout(id);
    };

    const scroller = (): HTMLElement =>
      (document.scrollingElement as HTMLElement | null) || document.documentElement;

    const updateGeometry = () => {
      const el = scroller();
      const viewport = window.innerHeight || document.documentElement.clientHeight;
      const total = Math.max(
        el.scrollHeight,
        document.documentElement.scrollHeight,
        document.body?.scrollHeight ?? 0,
      );
      const maxScroll = Math.max(0, total - viewport);
      if (maxScroll < 4) {
        track.style.visibility = "hidden";
        return;
      }
      track.style.visibility = "visible";
      const trackHeight = track.clientHeight;
      if (trackHeight <= 0) return;
      const thumbHeight = Math.max(28, Math.min(trackHeight, (viewport / total) * trackHeight));
      const scrollTop = Math.max(el.scrollTop || 0, window.scrollY || 0);
      const progress = Math.min(1, Math.max(0, scrollTop / maxScroll));
      const top = progress * (trackHeight - thumbHeight);
      thumb.style.height = `${thumbHeight}px`;
      thumb.style.transform = `translate3d(0, ${top}px, 0)`;
      track.style.setProperty("--scroll-progress", `${(progress * 100).toFixed(2)}%`);
    };

    const setActive = (next: boolean) => {
      if (active === next) return;
      active = next;
      track.classList.toggle("global-scrollbar--active", next);
    };

    const scheduleHide = () => {
      if (hideTimer !== null) window.clearTimeout(hideTimer);
      hideTimer = window.setTimeout(() => {
        hideTimer = null;
        setActive(false);
      }, 850);
    };

    const onScroll = () => {
      if (rafId !== null) return;
      rafId = raf(() => {
        rafId = null;
        updateGeometry();
        setActive(true);
        scheduleHide();
      });
    };

    const onResize = () => updateGeometry();

    updateGeometry();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize);
    window.visualViewport?.addEventListener("resize", onResize);

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => updateGeometry())
        : null;
    resizeObserver?.observe(document.documentElement);
    if (document.body) resizeObserver?.observe(document.body);

    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
      window.visualViewport?.removeEventListener("resize", onResize);
      resizeObserver?.disconnect();
      if (hideTimer !== null) window.clearTimeout(hideTimer);
      if (rafId !== null) caf(rafId);
    };
  }, []);

  return (
    <div ref={trackRef} aria-hidden="true" className="global-scrollbar">
      <div ref={thumbRef} className="global-scrollbar__thumb" />
    </div>
  );
};
