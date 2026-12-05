"use client";

import { useEffect, useRef } from "react";

/**
 * A thin bar at the top of the window that fills as the article body is read (progressive enhancement, no layout
 * shift: it is fixed and 3px tall). Measured against `.article-body`, so the comments, related articles and footer
 * below it do not count. Decorative: the reading position is already in the table of contents (ScrollSpy), so it is
 * hidden from assistive technology. It sits under the admin bar when one is shown (`--adminbar-h`, 0 for readers).
 * The width is written straight to the element, never through React state.
 */
export function ReadingProgress() {
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const body = document.querySelector<HTMLElement>(".article-body");
    const el = bar.current;
    if (!body || !el) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const rect = body.getBoundingClientRect();
      // 0 when the body's top reaches the top of the window, 1 when its end reaches the bottom.
      const total = rect.height - window.innerHeight;
      const done = total <= 0 ? (rect.top <= 0 ? 1 : 0) : Math.min(1, Math.max(0, -rect.top / total));
      el.style.transform = `scaleX(${done})`;
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-x-0 top-(--adminbar-h) z-50 h-[3px] print:hidden">
      <div ref={bar} className="h-full origin-left bg-accent" style={{ transform: "scaleX(0)" }} />
    </div>
  );
}
