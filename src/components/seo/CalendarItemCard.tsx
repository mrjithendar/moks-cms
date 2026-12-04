"use client";

import Link from "next/link";
import { useEffect, useId, useState, type ReactNode } from "react";
import { ChevronDown } from "@/components/icons";
import { buttonClass } from "@/components/ui/form";
import { ApiButton } from "./ApiButton";

const PHASE_TONE: Record<string, string> = {
  unscheduled: "bg-surface-sunken text-fg-muted ring-slate-600/20",
  scheduled: "bg-sky-50 text-sky-800 ring-sky-600/20 dark:bg-sky-500/10 dark:text-sky-300",
  published: "bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300",
};
const DRAFT_TONE: Record<string, string> = {
  none: "bg-surface text-fg-subtle ring-slate-600/20",
  outline: "bg-surface text-fg-muted ring-slate-600/20",
  writing: "bg-violet-50 text-violet-800 ring-violet-600/20 dark:bg-violet-500/10 dark:text-violet-300",
  failed: "bg-red-50 text-red-700 ring-red-600/20 dark:bg-red-500/10 dark:text-red-300",
  ready: "bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300",
  scheduled: "bg-sky-50 text-sky-800 ring-sky-600/20 dark:bg-sky-500/10 dark:text-sky-300",
  published: "bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300",
};
export const DRAFT_LABEL: Record<string, string> = {
  none: "No draft",
  outline: "Outline only",
  writing: "Writing…",
  failed: "Draft failed",
  ready: "Draft ready",
  scheduled: "Post scheduled",
  published: "Published",
};

const pill = "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset";

/**
 * One editorial calendar item: a header that is always visible (optional bulk-select checkbox, expand/collapse button,
 * title, phase, draft state, evidence badges, cannibalization hint, quick triage actions) and the details below when
 * expanded. Listens for `calendar:open-item` events dispatched by clicking a chip on the calendar grid.
 */
export function CalendarItemCard({
  id,
  title,
  phase,
  draft,
  postId,
  postPath,
  meta,
  when,
  overdue = false,
  evidenceBadges = [],
  similarPosts = [],
  stage = null,
  children,
  defaultOpen = false,
}: {
  id: string;
  title: string;
  phase: string;
  draft: string;
  postId?: string | null;
  postPath?: string | null;
  meta: string;
  when: string | null;
  overdue?: boolean;
  evidenceBadges?: string[];
  similarPosts?: { title: string; path: string | null }[];
  /** Where the item is in the editorial pipeline (D-148), when worth showing, and why. */
  stage?: { label: string; tone: "fail" | "info"; note: string | null } | null;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [flash, setFlash] = useState(false);
  const [selected, setSelected] = useState(false);
  const body = useId();

  useEffect(() => {
    const openIfTarget = (targetId: string | null) => {
      if (targetId !== id) return;
      setOpen(true);
      setFlash(true);
      document.getElementById(`item-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      const t = window.setTimeout(() => setFlash(false), 1800);
      return () => window.clearTimeout(t);
    };
    const onOpenEvent = (e: Event) => {
      openIfTarget((e as CustomEvent<{ id?: string }>).detail?.id ?? null);
    };
    const onBulkSync = (e: Event) => {
      const detail = (e as CustomEvent<{ ids?: string[] }>).detail;
      if (detail?.ids) setSelected(detail.ids.includes(id));
    };
    window.addEventListener("calendar:open-item", onOpenEvent);
    window.addEventListener("calendar:bulk-sync", onBulkSync);
    if (window.location.hash === `#item-${id}`) openIfTarget(id);
    return () => {
      window.removeEventListener("calendar:open-item", onOpenEvent);
      window.removeEventListener("calendar:bulk-sync", onBulkSync);
    };
  }, [id]);

  const toggleSelect = (checked: boolean) => {
    setSelected(checked);
    window.dispatchEvent(new CustomEvent("calendar:bulk-toggle", { detail: { id, checked } }));
  };

  const base = `/api/admin/seo/calendar/${id}`;
  const published = draft === "published";

  return (
    <article
      id={`item-${id}`}
      className={`rounded-xl border bg-surface shadow-sm transition-shadow ${
        flash ? "border-accent ring-2 ring-accent/30" : overdue ? "border-amber-400/70 dark:border-amber-500/40" : "border-line"
      }`}
    >
      <header className="flex items-start gap-2 p-4 sm:p-5">
        <input
          type="checkbox"
          aria-label={`Select ${title}`}
          checked={selected}
          onChange={(e) => toggleSelect(e.target.checked)}
          className="mt-2 h-4 w-4 shrink-0 rounded border-line-strong text-accent focus:ring-accent"
        />
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-controls={body}
          aria-label={open ? `Collapse ${title}` : `Expand ${title}`}
          className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-line text-fg-muted transition-colors hover:border-line-strong hover:bg-surface-sunken hover:text-fg"
        >
          <ChevronDown className={`h-4 w-4 transition-transform ${open ? "" : "-rotate-90"}`} />
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <button type="button" onClick={() => setOpen((v) => !v)} className="text-left text-base font-semibold text-fg [overflow-wrap:anywhere] hover:underline">
              {title}
            </button>
            {!open && (
              <div className="flex max-w-full flex-wrap items-center gap-1.5">
                {["none", "outline", "failed"].includes(draft) && (
                  <ApiButton url={`${base}/draft`} label={draft === "failed" ? "Retry draft" : "Generate"} variant="secondary" confirm={draft === "none" ? undefined : "Start the SEO agent on this draft?"} />
                )}
                {postId && !published && (
                  <Link className={buttonClass("secondary", "sm")} href={`/admin/posts/${postId}`}>Open draft</Link>
                )}
                {published && postPath && (
                  <Link className={buttonClass("secondary", "sm")} href={postPath} target="_blank" rel="noopener">View</Link>
                )}
                {!published && (
                  <ApiButton url={base} method="DELETE" label="Delete" variant="ghost" confirm={postId ? "Delete this item from the calendar? Its post is kept (a scheduled post goes back to draft)." : "Delete this item from the calendar?"} />
                )}
              </div>
            )}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
            <span className={`${pill} capitalize ${PHASE_TONE[phase] ?? PHASE_TONE.unscheduled}`}>{phase}</span>
            <span className={`${pill} ${DRAFT_TONE[draft] ?? DRAFT_TONE.none}`}>{DRAFT_LABEL[draft] ?? draft}</span>
            {stage && (
              <span className={`${pill} ${stage.tone === "fail" ? DRAFT_TONE.failed : "bg-surface text-fg-muted ring-slate-600/20"}`} title={stage.note ?? undefined}>
                {stage.label}
              </span>
            )}
            {evidenceBadges.map((badge) => (
              <span key={badge} className="inline-flex items-center rounded-full bg-surface-sunken px-2 py-0.5 text-xs font-medium tabular-nums text-fg-muted">
                {badge}
              </span>
            ))}
            {!published && similarPosts.length > 0 && (
              <span
                className="inline-flex items-center rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-900 ring-1 ring-inset ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-200"
                title={`Similar published post: ${similarPosts.map((p) => p.title).join("; ")}`}
              >
                Similar post exists
              </span>
            )}
            <span className="text-fg-subtle">{meta}</span>
            {when && <span className={`font-medium tabular-nums ${overdue ? "text-amber-800 dark:text-amber-200" : "text-fg-muted"}`}>{when}</span>}
          </div>
        </div>
      </header>
      <div id={body} hidden={!open} className="border-t border-line px-4 pb-4 pt-3 sm:px-5 sm:pb-5">
        {stage?.note && (
          <p className={`mb-3 rounded-md border px-3 py-2 text-sm ${stage.tone === "fail" ? "border-red-300 bg-red-50 text-red-900 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-100" : "border-line bg-surface-muted text-fg-muted"}`}>
            <span className="font-medium">{stage.label}:</span> {stage.note}
          </p>
        )}
        {children}
      </div>
    </article>
  );
}
