"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "./icons";

/**
 * A small pinned "On this page" button for phones and tablets (D-333): below 1280px the side contents is not shown,
 * so once the reader has scrolled past the contents box at the top of the article this button opens the same list
 * in a small panel. It goes away again near the end of the article body. `children` is the server-rendered
 * TableOfContents; following one of its links closes the panel.
 */
export function TocButton({ children }: { children: ReactNode }) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const body = document.querySelector<HTMLElement>(".article-body");
    if (!body) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const rect = body.getBoundingClientRect();
      // From when the top of the body has scrolled away to when its last screen is reached.
      const next = rect.top < -120 && rect.bottom > window.innerHeight * 0.6;
      setShown(next);
      if (!next) setOpen(false);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    const onDown = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  if (!shown) return null;
  return (
    <div ref={root} className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom))] left-[max(1rem,env(safe-area-inset-left))] z-30 print:hidden xl:hidden">
      {open && (
        <div
          id={id}
          // Following a link closes the panel; the browser then scrolls to the heading.
          onClick={(e) => (e.target as HTMLElement).closest("a") && setOpen(false)}
          className="absolute bottom-full left-0 mb-2 max-h-[min(60dvh,28rem)] w-[min(20rem,calc(100vw-2rem))] overflow-y-auto overscroll-contain rounded-xl border border-line bg-surface p-4 shadow-xl"
        >
          {children}
        </div>
      )}
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-line-strong bg-surface px-4 text-sm font-semibold text-fg shadow-lg transition-colors hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        On this page
        <ChevronDown className={`h-4 w-4 text-fg-subtle transition-transform ${open ? "" : "rotate-180"}`} />
      </button>
    </div>
  );
}
