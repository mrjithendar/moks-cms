"use client";

import { useEffect, useState } from "react";
import { formatLocal } from "@/components/LocalTime";
import { Button, Field, Input } from "@/components/ui/form";
import type { Finding } from "@/lib/seo-intel/article-rules";
import type { CheckGroup, CheckStatus, LiveAnalysis, LiveCheck } from "@/lib/seo-intel/live-analysis";
import { FOCUS_KEYPHRASE_MAX } from "@/lib/seo/field-limits";
import { Dialog } from "../Dialog";
import { analyseNow, type AnalysisSource } from "./useLiveAnalysis";

/**
 * The post editor's live SEO and readability analysis (D-134) and the pre-publish checklist. Both show the same
 * checks (lib/seo-intel/live-analysis.ts, built on the post-publish audit's own rules). Advice only: problems warn,
 * they never block saving or publishing.
 */

// Only types come from lib/seo-intel: the analysis itself (with its Markdown parser) loads on first use (useLiveAnalysis).
const GROUP_LABELS: Record<CheckGroup, string> = { keyphrase: "Focus keyphrase", seo: "SEO", readability: "Readability" };

const MARK: Record<CheckStatus, { icon: string; text: string; tone: string }> = {
  good: { icon: "✓", text: "Good", tone: "text-emerald-700 dark:text-emerald-300" },
  problem: { icon: "!", text: "Problem", tone: "text-amber-700 dark:text-amber-300" },
  suggestion: { icon: "i", text: "Suggestion", tone: "text-sky-700 dark:text-sky-300" },
  none: { icon: "–", text: "Not checked yet", tone: "text-fg-subtle" },
};

const severityStatus = (f: Finding): CheckStatus => (f.severity === "info" ? "suggestion" : "problem");

function Item({ status, label, message }: { status: CheckStatus; label?: string; message: string }) {
  const m = MARK[status];
  return (
    <li className="flex gap-2 text-sm" data-status={status}>
      <span aria-hidden="true" className={`mt-px w-4 shrink-0 text-center font-bold ${m.tone}`}>{m.icon}</span>
      <span className="min-w-0">
        <span className="sr-only">{m.text}: </span>
        {label && <span className="font-medium text-fg">{label}. </span>}
        <span className="text-fg-muted">{message}</span>
      </span>
    </li>
  );
}

/** Checks grouped (keyphrase, SEO, readability), then the audit's other findings. `only` keeps those statuses. */
export function CheckList({ analysis, only }: { analysis: LiveAnalysis; only?: CheckStatus[] }) {
  const keep = (s: CheckStatus) => !only || only.includes(s);
  const groups = (Object.keys(GROUP_LABELS) as CheckGroup[])
    .map((g) => ({ g, checks: analysis.checks.filter((c: LiveCheck) => c.group === g && keep(c.status)) }))
    .filter((x) => x.checks.length > 0);
  const other = analysis.other.filter((f) => keep(severityStatus(f)));
  return (
    <div className="space-y-3">
      {groups.map(({ g, checks }) => (
        <section key={g} aria-label={GROUP_LABELS[g]}>
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-fg-subtle">{GROUP_LABELS[g]}</h3>
          <ul className="space-y-1.5">
            {checks.map((c) => <Item key={c.id} status={c.status} label={c.label} message={c.message} />)}
          </ul>
        </section>
      ))}
      {other.length > 0 && (
        <section aria-label="More from the content audit">
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-fg-subtle">More from the content audit</h3>
          <ul className="space-y-1.5">
            {other.map((f, i) => <Item key={`${f.check}-${i}`} status={severityStatus(f)} message={f.message} />)}
          </ul>
        </section>
      )}
    </div>
  );
}

const summary = (a: LiveAnalysis) =>
  a.counts.problems + a.counts.suggestions === 0
    ? "Every check passes."
    : [a.counts.problems && `${a.counts.problems} problem${a.counts.problems === 1 ? "" : "s"}`, a.counts.suggestions && `${a.counts.suggestions} suggestion${a.counts.suggestions === 1 ? "" : "s"}`].filter(Boolean).join(" · ");

/** The sidebar panel: the focus keyphrase field and the live checklist. */
export function SeoAnalysisPanel({ analysis, keyphrase, onKeyphraseChange }: { analysis: LiveAnalysis | "failed" | null; keyphrase: string | null; onKeyphraseChange: (value: string | null) => void }) {
  return (
    <div className="space-y-4" data-testid="seo-analysis">
      <Field
        label="Focus keyphrase"
        optional
        htmlFor="focusKeyphrase"
        hint="The words you want this post to be found for. Checked in the title, SEO title, meta description, URL slug, first paragraph and subheadings. Readers never see it."
      >
        <Input id="focusKeyphrase" value={keyphrase ?? ""} maxLength={FOCUS_KEYPHRASE_MAX} onChange={(e) => onKeyphraseChange(e.target.value || null)} />
      </Field>
      {analysis === "failed" ? (
        <p className="text-sm text-fg-subtle">The checks could not run in this browser. Reload the page to try again; saving and publishing work as usual.</p>
      ) : !analysis ? (
        <p className="text-sm text-fg-subtle">Analysing…</p>
      ) : (
        <>
          <p className="text-sm font-medium text-fg">
            {summary(analysis)}
            {analysis.readability.words > 0 && <span className="font-normal text-fg-subtle"> · {analysis.readability.words} words of prose</span>}
          </p>
          {!analysis.keyphrase && <p className="text-sm text-fg-subtle">Add a focus keyphrase to check where it appears.</p>}
          <CheckList analysis={analysis} />
        </>
      )}
      <p className="text-xs text-fg-subtle">Advice only: nothing here blocks publishing. Updated when you pause typing; code blocks are not scored.</p>
    </div>
  );
}

/**
 * Publish (or Schedule) asks here first: the checks that need attention, then Publish. Warn-only: the button always
 * publishes, whatever the checklist says.
 */
export function PublishChecklistDialog({
  open,
  onClose,
  onConfirm,
  source,
  scheduleAt,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  source: AnalysisSource;
  /** A future publish time: the dialog schedules instead of publishing now. */
  scheduleAt: string | null;
}) {
  const [analysis, setAnalysis] = useState<LiveAnalysis | "failed" | null>(null);
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setAnalysis(null);
  }
  useEffect(() => {
    if (!open) return;
    let live = true;
    analyseNow(source).then(
      (r) => live && setAnalysis(r),
      () => live && setAnalysis("failed"),
    );
    return () => {
      live = false;
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps -- one check per opening, of what the editor holds then
  const result = analysis === "failed" ? null : analysis;
  const attention = result ? result.counts.problems + result.counts.suggestions : 0;
  const action = scheduleAt ? "Schedule" : "Publish";
  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="md"
      title={scheduleAt ? "Before you schedule" : "Before you publish"}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Keep editing</Button>
          <Button type="button" data-autofocus onClick={onConfirm}>{result && result.counts.problems > 0 ? `${action} anyway` : action}</Button>
        </div>
      }
    >
      <div className="space-y-4" data-testid="publish-checklist">
        {scheduleAt && <p className="text-sm text-fg">The post will be published on {formatLocal(new Date(scheduleAt).toISOString())}.</p>}
        {analysis === "failed" ? (
          <p className="text-sm text-fg-subtle">The SEO and readability checks could not run. You can still {action.toLowerCase()}.</p>
        ) : !result ? (
          <p className="text-sm text-fg-subtle">Checking…</p>
        ) : attention === 0 ? (
          <p className="text-sm text-fg">Every SEO and readability check passes.</p>
        ) : (
          <>
            <p className="text-sm text-fg">
              {summary(result)}. These are advice: you can {action.toLowerCase()} anyway, or keep editing and come back.
            </p>
            <CheckList analysis={result} only={["problem", "suggestion"]} />
          </>
        )}
      </div>
    </Dialog>
  );
}
