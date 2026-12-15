"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useUnsavedChanges } from "@/components/admin/SettingsSections";
import { Button } from "@/components/ui/form";

/** A form's values as one string, to tell whether anything changed since it was drawn or last saved. */
function snapshot(form: HTMLFormElement): string {
  return JSON.stringify([...new FormData(form).entries()].map(([k, v]) => [k, typeof v === "string" ? v : v.name]));
}

/**
 * The save button of a long settings form, and a save bar that stays in view (UI plan phase 1b, D-332). Put it inside
 * the `<form>` where the Save button was. It watches the form itself (any field, a server form or a client one), so a
 * page need not track changes: once a value differs from what was drawn or last submitted, "Unsaved changes" shows by
 * the button, and while the form is on screen but its button is scrolled out of view, a bar fixed to the bottom of the
 * screen says so with a Save button of its own (below the sticky admin chrome, never over it). Leaving the page then
 * asks first (useUnsavedChanges). `what` names the form in that bar ("Unsaved changes in Storage"), since a settings
 * page stacks several forms.
 */
export function SaveBar({ label, what, busy = false, disabled = false, size = "md", className = "" }: { label: ReactNode; what?: string; busy?: boolean; disabled?: boolean; size?: "sm" | "md"; className?: string }) {
  const row = useRef<HTMLDivElement>(null);
  const [dirty, setDirty] = useState(false);
  const [formInView, setFormInView] = useState(false);
  const [rowInView, setRowInView] = useState(true);
  useUnsavedChanges(dirty);

  useEffect(() => {
    const form = row.current?.closest("form");
    if (!form) return;
    let base = snapshot(form);
    const check = () => setDirty(snapshot(form) !== base);
    // A reset (React resets a server form after its action) applies after the event: look once it has.
    const onReset = () => window.setTimeout(check, 0);
    const onSubmit = () => {
      base = snapshot(form);
      setDirty(false);
    };
    form.addEventListener("input", check);
    form.addEventListener("change", check);
    form.addEventListener("reset", onReset);
    form.addEventListener("submit", onSubmit);
    let observer: IntersectionObserver | undefined;
    if (typeof IntersectionObserver === "function" && row.current) {
      const target = row.current;
      observer = new IntersectionObserver((entries) => {
        for (const e of entries) {
          if (e.target === form) setFormInView(e.isIntersecting);
          else if (e.target === target) setRowInView(e.isIntersecting);
        }
      });
      observer.observe(form);
      observer.observe(target);
    }
    return () => {
      form.removeEventListener("input", check);
      form.removeEventListener("change", check);
      form.removeEventListener("reset", onReset);
      form.removeEventListener("submit", onSubmit);
      observer?.disconnect();
    };
  }, []);

  const floating = dirty && formInView && !rowInView;
  return (
    <>
      <div ref={row} className={`flex flex-wrap items-center gap-3 ${className}`}>
        <Button type="submit" size={size} loading={busy} disabled={disabled}>
          {label}
        </Button>
        {dirty && (
          <span role="status" className="text-sm font-medium text-warning">
            Unsaved changes
          </span>
        )}
      </div>
      {floating && (
        <div
          data-save-bar
          className="fixed inset-x-0 bottom-0 z-40 flex items-center justify-between gap-3 border-t border-line bg-surface/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-lg backdrop-blur-md sm:inset-x-auto sm:bottom-4 sm:left-1/2 sm:w-[min(36rem,calc(100%-2rem))] sm:-translate-x-1/2 sm:rounded-xl sm:border sm:pb-3"
        >
          <p className="min-w-0 text-sm font-medium text-fg">
            Unsaved changes{what ? <span className="font-normal text-fg-muted"> in {what}</span> : null}
          </p>
          <Button type="submit" size="sm" loading={busy} disabled={disabled}>
            Save
          </Button>
        </div>
      )}
    </>
  );
}
