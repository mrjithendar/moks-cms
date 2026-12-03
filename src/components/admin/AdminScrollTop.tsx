"use client";

import { useEffect, useState } from "react";
import { ArrowUp } from "@/components/icons";

/**
 * Floating "Back to top" button for long admin pages.
 * Fades in quietly once the user scrolls past 480px and respects `prefers-reduced-motion`.
 */
export function AdminScrollTop() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const onScroll = () => setVisible(window.scrollY > 480);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  if (!visible) return null;

  const scrollUp = () => {
    const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
  };

  return (
    <button
      type="button"
      onClick={scrollUp}
      aria-label="Scroll back to top"
      title="Back to top"
      className="fixed bottom-5 right-5 z-30 inline-flex h-10 items-center gap-1.5 rounded-full border border-line-strong bg-surface/95 px-3.5 text-xs font-semibold text-fg shadow-md backdrop-blur-md transition-all hover:-translate-y-0.5 hover:border-accent hover:text-accent-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-safe:animate-[settings-panel-in_160ms_ease-out] print:hidden"
    >
      <ArrowUp className="h-3.5 w-3.5" />
      <span className="hidden sm:inline">Top</span>
    </button>
  );
}
