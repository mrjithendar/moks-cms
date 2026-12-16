"use client";

import Link from "@/components/admin/AdminLink";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/form";
import type { MaintenanceView } from "@/lib/editorial/maintenance";

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { dateStyle: "medium" }) : "");

/** The line under the status: what it means for the article. Pure, so it is tested without rendering. */
export function maintenanceLine(v: Pick<MaintenanceView, "status" | "lastVerifiedAt" | "correction">): string {
  const verified = v.lastVerifiedAt ? ` Last verified in the lab ${day(v.lastVerifiedAt)}.` : "";
  switch (v.status) {
    case "current":
      return `Nothing found that needs a change.${verified}`;
    case "verification_due":
      return `The weekly lab check of its commands is due.${verified}`;
    case "potentially_outdated":
      return `Something it depends on has changed or is outdated; its examples are queued for a lab check.${verified}`;
    case "broken_example":
      return "A command that passed the lab before fails now. The live article is unchanged.";
    case "documentation_changed":
      return "A page it links to moved or no longer answers.";
    case "refresh_recommended":
      return `A refresh would help (search decline, changed output or a dated practice).${verified}`;
    case "correction_proposed":
      return "A correction was proposed and its changed commands are being tested in the isolated lab. Nothing is published.";
    case "awaiting_approval":
      return "A tested correction waits in the review queue. It is published only when you approve it.";
  }
}

const TONE: Record<MaintenanceView["status"], string> = {
  current: "border-line bg-surface-muted text-fg",
  verification_due: "border-line bg-surface-muted text-fg",
  refresh_recommended: "border-line bg-surface-muted text-fg",
  potentially_outdated: "border-warning-line bg-warning-soft text-warning-strong",
  documentation_changed: "border-warning-line bg-warning-soft text-warning-strong",
  correction_proposed: "border-warning-line bg-warning-soft text-warning-strong",
  awaiting_approval: "border-warning-line bg-warning-soft text-warning-strong",
  broken_example: "border-danger/40 bg-danger-soft text-danger-strong",
};

/**
 * Content maintenance of a published article (D-353): its status, the reasons, the tested versions, the correction and
 * Check now. A correction never changes the article here: it is a draft in the review queue. Admins only.
 */
export function MaintenancePanel({ postId, view }: { postId: string; view: MaintenanceView | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const check = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/posts/${postId}/maintenance`, { method: "POST" });
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(j.error ?? `Request failed (${res.status}).`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const reasons = view?.signals.filter((s) => s.outcome) ?? [];
  const notes = view?.signals.filter((s) => !s.outcome) ?? [];
  return (
    <section aria-label="Content maintenance" data-maintenance={view?.status ?? "unscanned"} className={`mb-4 rounded-lg border p-3 text-sm ${view ? TONE[view.status] : "border-line bg-surface-muted text-fg"}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="min-w-0 flex-1">
          <strong className="font-semibold">Content maintenance</strong> · {view ? <><span className="font-medium">{view.label}.</span> {maintenanceLine(view)}</> : "Not checked yet. The daily maintenance scan reads its dependencies, or press Check now."}
        </p>
        <Button type="button" variant="secondary" size="sm" loading={busy} disabled={busy} onClick={check}>
          Check now
        </Button>
      </div>
      {reasons.length > 0 && (
        <ul aria-label="Reasons" className="mt-2 list-disc space-y-1 pl-5">
          {reasons.slice(0, 8).map((s, i) => (
            <li key={i} className="[overflow-wrap:anywhere]">
              {s.message}
              {s.source && (
                <>
                  {" "}
                  <a href={s.source} target="_blank" rel="noopener noreferrer nofollow" className="underline">
                    Source
                  </a>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {view?.correction && (
        <div className="mt-2 rounded border border-line bg-surface p-2 text-fg">
          <p>
            <strong className="font-semibold">Correction</strong> ({view.correction.state === "testing" ? "being tested in the lab" : view.correction.state === "submitted" ? "waiting for review" : view.correction.state === "failed" ? "failed its test, not proposed" : "passed its test"}):{" "}
            {view.correction.fixes.map((f) => `${f.from.trim()} → ${f.to.trim()}`).join("; ")}
          </p>
          {view.correction.note && <p className="mt-1 text-xs">{view.correction.note}</p>}
          {view.correction.state === "submitted" && view.correction.draftId && (
            <Link href={`/admin/review/${view.correction.draftId}`} className="mt-1 inline-block text-xs underline">
              Review the correction
            </Link>
          )}
        </div>
      )}
      {view && (
        <details className="mt-2 text-xs">
          <summary className="cursor-pointer">
            Dependencies ({view.inventory.map((k) => `${k.count} ${k.kind.replace("_", " ")}`).join(", ") || "none"}){view.testedVersions.length > 0 && ` · tested with ${view.testedVersions.map((t) => `${t.name} ${t.version}`).join(", ")}`}
          </summary>
          <ul className="mt-1 space-y-0.5">
            {view.dependencies.map((d, i) => (
              <li key={i} className="[overflow-wrap:anywhere]">
                {d.kind.replace("_", " ")}: <code>{d.name}</code>
                {d.version ? ` ${d.version}` : ""}
                {d.latest && d.latest !== d.version ? ` (latest ${d.latest})` : ""}
                {d.verified ? " · lab-verified" : ""}
              </li>
            ))}
          </ul>
          {notes.length > 0 && (
            <ul aria-label="Notes" className="mt-1 list-disc pl-5">
              {notes.slice(0, 5).map((s, i) => (
                <li key={i}>{s.message}</li>
              ))}
            </ul>
          )}
          {view.scannedAt && <p className="mt-1">Checked {day(view.scannedAt)}.</p>}
        </details>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs text-danger">
          {error}
        </p>
      )}
    </section>
  );
}
