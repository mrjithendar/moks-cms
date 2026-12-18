"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Card } from "@/components/admin/ui";
import { Alert, Button, Field, Textarea } from "@/components/ui/form";
import type { QualityReport } from "@/lib/editorial/quality/report";
import { ClaimEvidence } from "./ClaimEvidence";

/**
 * The quality report of one calendar item (D-180): the gate, every check by category with its evidence, the Visual
 * Auditor's verdict per image, and the actions a person takes: Approve (only when every mandatory check passed on the
 * post as it is now) and Check again. Corrections are made in the post editor; saving the post checks it again.
 */

const CATEGORY_LABELS: Record<string, string> = { content: "Content", seo: "SEO", images: "Images", workflow: "Workflow" };
const STATUS_LOOK: Record<string, { label: string; cls: string }> = {
  passed: { label: "Passed", cls: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200" },
  failed: { label: "Failed", cls: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200" },
  warning: { label: "Warning", cls: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200" },
  unverified: { label: "Unverified", cls: "bg-violet-100 text-violet-900 dark:bg-violet-950 dark:text-violet-200" },
  skipped: { label: "Skipped", cls: "bg-surface-muted text-fg-muted" },
  pending: { label: "Waiting", cls: "bg-surface-muted text-fg-subtle" },
};
const VERDICT_LOOK: Record<string, string> = { pass: "passed", fix: "warning", fail: "failed", unverified: "unverified" };
const SOURCE_LABELS: Record<string, string> = { rules: "rules", visual: "Visual Auditor", editorial: "Editorial Quality Reviewer" };
const TRIGGERS: Record<string, string> = { pipeline: "pipeline", edit: "after an edit", rerun: "asked again", manual: "manual" };

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "");

function StatusBadge({ status }: { status: string }) {
  const look = STATUS_LOOK[status] ?? STATUS_LOOK.pending!;
  return <span className={`inline-block shrink-0 rounded px-1.5 py-0.5 text-xs font-semibold ${look.cls}`}>{look.label}</span>;
}

function Evidence({ evidence }: { evidence: Record<string, unknown> }) {
  const keys = Object.keys(evidence).filter((k) => evidence[k] !== null && evidence[k] !== undefined && !(Array.isArray(evidence[k]) && (evidence[k] as unknown[]).length === 0));
  if (!keys.length) return null;
  return (
    <details className="mt-1 text-xs text-fg-subtle">
      <summary className="cursor-pointer">Evidence</summary>
      <pre className="mt-1 max-h-64 overflow-auto rounded bg-surface-muted p-2 whitespace-pre-wrap [overflow-wrap:anywhere]">{JSON.stringify(Object.fromEntries(keys.map((k) => [k, evidence[k]])), null, 2)}</pre>
    </details>
  );
}

function GateSummary({ report }: { report: QualityReport }) {
  const { gate, run, enabled, item } = report;
  const tone = gate.status === "passed" ? "success" : gate.status === "running" || gate.status === "not_run" ? "info" : "error";
  const text =
    gate.status === "passed"
      ? gate.approval
        ? `Approved by ${gate.approval.by} on ${when(gate.approval.at)}.`
        : item.pipelineState === "ready_for_review"
          ? "Every mandatory check passed. A person reviews the article and approves it."
          : "Every mandatory check passed."
      : gate.status === "blocked"
        ? `${gate.failures.length} mandatory check${gate.failures.length === 1 ? "" : "s"} failed or could not be made. Correct the post (saving it checks it again), or check again once the cause is fixed.`
        : gate.status === "running"
          ? `Checking: waiting for ${(run?.pending ?? []).map((p) => (p === "visual" ? "the Visual Auditor" : "the Editorial Quality Reviewer")).join(" and ") || "the results"}.`
          : gate.status === "stale"
            ? "The post or its images changed since the last check: these results are about an earlier version. Check again."
            : "Not checked yet.";
  return (
    <Alert tone={tone}>
      <p className="font-medium">{text}</p>
      {!enabled && (
        <p className="mt-1 text-sm">
          The quality gate is off (Editorial → Editorial Settings → Writing → Quality Controls → Quality review): these checks are for information
          {report.blockers.length > 0 ? ", but the critical failures below still hold approval and publishing (no switch turns them off)." : " and do not hold the item."}
        </p>
      )}
      {report.blockers.length > 0 && (
        <div className="mt-2 text-sm">
          <p className="font-medium">Critical failures block approval and publishing, whatever the score:</p>
          {report.blockersFrom === "rules" && <p className="mt-1">Found by the rules on the post as it is now (no check run is about this version yet). Scheduling and approval go by these.</p>}
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {report.blockers.map((f) => (
              <li key={f.checkId}>
                <span className="font-medium">{f.label}</span>: {f.explanation}
              </li>
            ))}
          </ul>
          {report.ruleClaims.length > 0 && (
            <div className="mt-2">
              <p className="font-medium">Sentences that hold it:</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">
                {report.ruleClaims.map((c) => (
                  <li key={c.key}>
                    “{c.claim}”{c.section ? ` (${c.section})` : ""}: {c.reason}
                  </li>
                ))}
              </ul>
              <p className="mt-1">Change each sentence to what your evidence supports: the hold lifts once nothing critical is left. To accept a claim you know is true instead, check the post first, then accept it in the claims list.</p>
            </div>
          )}
        </div>
      )}
      {report.score !== null && (
        <p className="mt-1 text-sm">
          Quality score {report.score}/100 (checks passed, warnings count half). The score is a summary only: it never overrides a failed mandatory or critical check.
        </p>
      )}
      {gate.status !== "running" && gate.failures.length > 0 && (
        <ul className="mt-2 list-disc space-y-0.5 pl-5 text-sm">
          {gate.failures.map((f) => (
            <li key={f.checkId}>
              <span className="font-medium">{f.label}</span> ({f.status}): {f.explanation}
            </li>
          ))}
        </ul>
      )}
    </Alert>
  );
}

function Actions({ report }: { report: QualityReport }) {
  const router = useRouter();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<"approve" | "rerun" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; issues?: string[] } | null>(null);
  const canApprove = report.item.pipelineState === "ready_for_review" && report.gate.status === "passed" && !report.gate.approval;
  const canRerun = !!report.item.postId && report.item.status !== "published" && report.item.status !== "dropped";

  async function act(action: "approve" | "rerun") {
    if (action === "approve" && !window.confirm("Approve this article? It becomes Validated and your publishing policy applies to it.")) return;
    setBusy(action);
    setMsg(null);
    try {
      const res = await fetch(`/api/admin/editorial/quality/${report.item.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action === "approve" ? { action, note: note.trim() || null } : { action }) });
      const data = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[] };
      if (!res.ok) setMsg({ ok: false, text: data.error ?? `Request failed (${res.status})`, issues: data.issues });
      else setMsg({ ok: true, text: action === "approve" ? "Approved." : "Checking again." });
      router.refresh();
    } catch {
      setMsg({ ok: false, text: "Could not reach the server." });
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card className="space-y-4">
      <h2 className="text-base font-semibold text-fg">Human review</h2>
      <p className="text-sm text-fg-muted">
        Read the article (Preview / edit), the checks and the image audit below. Approve it only when you would publish it as it is. To correct it, edit the post: saving it checks it again. Suggested alt text and audit notes are never applied for you.
      </p>
      {canApprove && (
        <Field label="Note with your approval" htmlFor="q-note" optional>
          <Textarea id="q-note" rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={!canApprove || busy !== null} onClick={() => act("approve")}>
          {busy === "approve" ? "Approving…" : "Approve"}
        </Button>
        <Button type="button" variant="secondary" disabled={!canRerun || busy !== null} onClick={() => act("rerun")}>
          {busy === "rerun" ? "Starting…" : "Check again"}
        </Button>
      </div>
      {!canApprove && report.item.pipelineState !== "ready_for_review" && <p className="text-xs text-fg-subtle">Approve is available when the item is Ready for review.</p>}
      {msg && (
        <Alert tone={msg.ok ? "success" : "error"}>
          {msg.text}
          {msg.issues?.length ? (
            <ul className="mt-1 list-disc pl-5">
              {msg.issues.map((i) => (
                <li key={i}>{i}</li>
              ))}
            </ul>
          ) : null}
        </Alert>
      )}
    </Card>
  );
}

export function QualityPanel({ report }: { report: QualityReport }) {
  const router = useRouter();
  const running = report.gate.status === "running";
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => router.refresh(), 10_000);
    return () => clearInterval(t);
  }, [running, router]);

  return (
    <div className="space-y-6">
      <GateSummary report={report} />
      <Actions report={report} />
      {report.run && (
        <p className="text-xs text-fg-subtle">
          Check run {report.run.id.slice(0, 8)} · {TRIGGERS[report.run.trigger] ?? report.run.trigger} · started {when(report.run.startedAt)}
          {report.run.finishedAt && ` · finished ${when(report.run.finishedAt)}`} · checks {report.run.version} · post version {report.run.postVersion}
          {!report.run.current && " · about an earlier version"}
        </p>
      )}
      <ClaimEvidence report={report} />
      {report.categories.map((cat) => (
        <Card key={cat.category}>
          <h2 className="mb-3 text-base font-semibold text-fg">{CATEGORY_LABELS[cat.category] ?? cat.category}</h2>
          <ul className="divide-y divide-line">
            {cat.checks.map((c) => (
              <li key={c.checkId} className="py-2">
                <div className="flex items-start gap-2">
                  <StatusBadge status={c.status} />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-fg">
                      {c.label}
                      <span className="ml-2 text-xs font-normal text-fg-subtle">
                        {c.mandatory ? "mandatory" : "advisory"} · {SOURCE_LABELS[c.source] ?? c.source}
                      </span>
                    </p>
                    {"explanation" in c && <p className="text-sm text-fg-muted [overflow-wrap:anywhere]">{c.explanation}</p>}
                    {"evidence" in c && <Evidence evidence={c.evidence} />}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      ))}
      {report.audits.length > 0 && (
        <Card>
          <h2 className="mb-3 text-base font-semibold text-fg">Visual audit</h2>
          <ul className="divide-y divide-line">
            {report.audits.map((a) => (
              <li key={a.imageKey} className="flex flex-wrap gap-4 py-3">
                {/* eslint-disable-next-line @next/next/no-img-element -- the audited file as the article shows it */}
                <img src={a.src} alt="" className="h-20 w-32 shrink-0 rounded border border-line object-cover" loading="lazy" />
                <div className="min-w-0 flex-1 space-y-1 text-sm">
                  <p className="flex flex-wrap items-center gap-2">
                    <StatusBadge status={VERDICT_LOOK[a.verdict] ?? "unverified"} />
                    <span className="font-medium text-fg">{a.imageKey}</span>
                    <span className="text-xs text-fg-subtle">
                      {a.role}
                      {a.score !== null && ` · score ${Math.round(a.score * 100)}%`}
                      {a.model && ` · ${a.model}`}
                    </span>
                  </p>
                  {a.issues.length > 0 && (
                    <ul className="list-disc pl-5 text-fg-muted">
                      {a.issues.map((i, n) => (
                        <li key={n} className="[overflow-wrap:anywhere]">
                          {i}
                        </li>
                      ))}
                    </ul>
                  )}
                  {a.suggestedAlt && <p className="text-fg-muted">Suggested alt text: “{a.suggestedAlt}”</p>}
                  {Object.keys(a.aspects).length > 0 && (
                    <p className="flex flex-wrap gap-1 text-xs">
                      {Object.entries(a.aspects).map(([k, v]) => (
                        <span key={k} className={`rounded px-1 ${STATUS_LOOK[v ?? "pending"]?.cls ?? ""}`}>
                          {k.replace("_", " ")}
                        </span>
                      ))}
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {report.history.length > 1 && (
        <Card>
          <h2 className="mb-3 text-base font-semibold text-fg">Earlier checks</h2>
          <ol className="space-y-1 text-sm text-fg-muted">
            {report.history.map((h) => (
              <li key={h.id}>
                {when(h.startedAt)} · {TRIGGERS[h.trigger] ?? h.trigger} · {h.status === "complete" ? (h.readiness === "ready_for_review" ? "passed" : "blocked") : h.status}
                {Object.entries(h.summary)
                  .map(([k, v]) => ` · ${v} ${k}`)
                  .join("")}
                {h.approvedBy && ` · approved by ${h.approvedBy}`}
                {!h.current && " · earlier version"}
              </li>
            ))}
          </ol>
        </Card>
      )}
    </div>
  );
}
