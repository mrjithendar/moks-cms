"use client";

import { Alert, Button } from "@/components/ui/form";
import type { ImagePlan, PlanSlot } from "@/lib/media-gen/plan";
import { Dialog } from "../Dialog";

/** Where a suggestion goes, in words. */
export function placementLabel(slot: PlanSlot): string {
  if (slot.placement.kind === "cover") return "Cover";
  return slot.placement.heading ? `End of “${slot.placement.heading}”` : "End of the text";
}

/**
 * Plan images (D-143): what the content would gain from and where, worked out from the text (lib/media-gen/plan.ts),
 * nothing generated yet. Each suggestion opens the usual Generate image or Make an infographic dialog with the
 * section as its focus; the author checks the result and its alt text there, and it is put at the end of its section
 * (or used as the cover). Sections that get nothing are listed with the reason.
 */
export function ImagePlanDialog({
  open,
  onClose,
  plan,
  done,
  canImage,
  canDraw,
  onStart,
}: {
  open: boolean;
  onClose: () => void;
  plan: ImagePlan;
  /** Suggestions already made in this session (inserted or set as the cover). */
  done: ReadonlySet<string>;
  /** Whether image generation and drawing infographics are available here (else that row says why it is off). */
  canImage: { enabled: boolean; reason?: string };
  canDraw: { enabled: boolean; reason?: string };
  onStart: (slot: PlanSlot) => void;
}) {
  const open_ = plan.slots.filter((s) => !done.has(s.id));
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Plan images"
      size="lg"
      footer={
        <div className="flex justify-end">
          <Button type="button" variant="ghost" onClick={onClose}>
            Close
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        <p className="text-sm text-fg-muted">
          Suggestions from the text as it is now ({plan.words} words, {plan.sections} {plan.sections === 1 ? "section" : "sections"}). Nothing is generated until you start one: each opens the usual dialog, you check the result and its alt text, and it goes
          at the end of its section. Diagrams and infographics are drawn by the site with your article&apos;s own words; illustrations come from the image model.
        </p>
        {plan.slots.length === 0 ? (
          <Alert tone="info">Nothing to add: no section would show its point better with a visual. The reasons are below.</Alert>
        ) : open_.length === 0 ? (
          <Alert tone="info">Every suggestion has been made. Save the {plan.slots.some((s) => s.placement.kind === "section") ? "text" : "cover"} to keep it.</Alert>
        ) : null}
        <ol className="space-y-3" aria-label="Suggested images">
          {plan.slots.map((s) => {
            const made = done.has(s.id);
            const can = s.type === "drawn" ? canDraw : canImage;
            return (
              <li key={s.id} className={`rounded-xl border border-line p-4 ${made ? "opacity-60" : ""}`}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="text-xs font-semibold uppercase tracking-wide text-fg-subtle [overflow-wrap:anywhere]">{placementLabel(s)}</p>
                    <p className="font-semibold text-fg">{s.title}</p>
                    <p className="text-sm text-fg-muted">{s.reason}</p>
                    {s.focus && (
                      <details className="text-sm">
                        <summary className="cursor-pointer text-fg-subtle">What it works from</summary>
                        <p className="mt-1 whitespace-pre-wrap text-fg-muted [overflow-wrap:anywhere]">{s.focus}</p>
                      </details>
                    )}
                  </div>
                  <div className="shrink-0">
                    {made ? (
                      <span className="text-sm font-medium text-fg-muted">✓ Added</span>
                    ) : (
                      <Button type="button" size="sm" variant={s.type === "drawn" ? "secondary" : "primary"} onClick={() => onStart(s)} disabled={!can.enabled} title={can.enabled ? undefined : can.reason}>
                        {s.type === "drawn" ? "📊 Draw it" : "✨ Generate"}
                      </Button>
                    )}
                  </div>
                </div>
                {!made && !can.enabled && can.reason && <p className="mt-2 text-xs text-fg-subtle">{can.reason}</p>}
              </li>
            );
          })}
        </ol>
        {plan.skipped.length > 0 && (
          <details className="rounded-xl border border-line px-4 py-3 text-sm">
            <summary className="cursor-pointer font-medium text-fg">Not suggested ({plan.skipped.length})</summary>
            <ul className="mt-2 space-y-1.5">
              {plan.skipped.map((k, n) => (
                <li key={`${k.heading}-${n}`} className="text-fg-muted [overflow-wrap:anywhere]">
                  <span className="font-medium text-fg">{k.heading}</span>: {k.reason}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </Dialog>
  );
}
