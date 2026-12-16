"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Card } from "@/components/admin/ui";
import { Alert, Button } from "@/components/ui/form";
import type { QualityReport } from "@/lib/editorial/quality/report";
import { CLAIM_VERDICT_LABELS, CLAIM_VERDICTS, type ClaimVerdict, type EvaluatedClaim } from "@/lib/editorial/quality/types";

/**
 * Claim-to-evidence (Phase 11, D-355): the material factual claims of the item's latest check run, each with the
 * evidence it was matched against, its verdict and how sure the match is. An admin accepts a claim they checked
 * (their word that it is true) or rejects one that is wrong (approval then waits for a fix). In a crew draft a section
 * with claims that block can be rewritten on its own (the existing section rewrite, with the claims as instructions).
 * One list with a filter, paged on the server: no tabs.
 */

const VERDICT_CLS: Record<ClaimVerdict, string> = {
  supported: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  contradicted: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
  unsupported: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
  outdated: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  opinion: "bg-surface-muted text-fg-muted",
  needs_review: "bg-violet-100 text-violet-900 dark:bg-violet-950 dark:text-violet-200",
};
const KIND_LABELS: Record<string, string> = { number: "figure", quantity: "quantity", version: "version", date: "date", production: "production", first_hand: "first-hand" };
const EVIDENCE_LABELS: Record<string, string> = { lab: "Lab output", excerpt: "retrieved source excerpt", research: "research evidence", author_notes: "author's notes" };
const PAGE = 25;

type Filter = ClaimVerdict | "blocking" | "";
type Page = { claims: EvaluatedClaim[]; total: number; offset: number };

export function ClaimEvidence({ report }: { report: QualityReport }) {
  const router = useRouter();
  const item = report.item;
  const claimCheck = report.categories.flatMap((c) => c.checks).find((c) => c.checkId === "claim_evidence");
  const rewritable = !!claimCheck && "evidence" in claimCheck && claimCheck.evidence.aiDrafted === true && item.status !== "published";
  const [filter, setFilter] = useState<Filter>("");
  const [page, setPage] = useState<Page>({ claims: report.claims.first, total: report.claims.total, offset: 0 });
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; issues?: string[] } | null>(null);
  const counts = report.claims.counts;

  async function load(next: Filter, offset: number) {
    setBusy("load");
    try {
      const q = new URLSearchParams({ limit: String(PAGE), offset: String(offset), ...(next ? { verdict: next } : {}) });
      const res = await fetch(`/api/admin/editorial/quality/${item.id}/claims?${q}`);
      const data = (await res.json().catch(() => ({}))) as { claims?: EvaluatedClaim[]; total?: number; error?: string };
      if (!res.ok) setMsg({ ok: false, text: data.error ?? `Could not load the claims (${res.status}).` });
      else setPage({ claims: data.claims ?? [], total: data.total ?? 0, offset });
    } catch {
      setMsg({ ok: false, text: "Could not reach the server." });
    } finally {
      setBusy(null);
    }
  }

  async function decide(c: EvaluatedClaim, decision: "accepted" | "rejected" | "clear") {
    let note: string | null = null;
    if (decision === "rejected") {
      note = window.prompt("What is wrong with this claim? (The note goes with the rejection.)")?.trim() || null;
      if (!note) return;
    } else if (decision === "accepted" && !window.confirm("Accept this claim? You confirm it is true as written; it then no longer blocks approval.")) return;
    setBusy(c.key);
    setMsg(null);
    try {
      const res = await fetch(`/api/admin/editorial/quality/${item.id}/claims`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ claimKeys: [c.key], decision, note }) });
      const data = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[]; blocking?: number; rechecking?: boolean };
      if (!res.ok) setMsg({ ok: false, text: data.error ?? `Request failed (${res.status})`, issues: data.issues });
      else setMsg({ ok: true, text: `${decision === "clear" ? "Decision cleared" : decision === "accepted" ? "Accepted" : "Rejected"}. ${data.blocking ? `${data.blocking} claim${data.blocking === 1 ? "" : "s"} still block approval.` : "No claim blocks approval now."}${data.rechecking ? " The item is checked again." : ""}` });
      await load(filter, page.offset);
      router.refresh();
    } finally {
      setBusy(null);
    }
  }

  const sections = useMemo(() => {
    const by = new Map<string, EvaluatedClaim[]>();
    for (const c of page.claims) if (c.blocking && c.section) by.set(c.section, [...(by.get(c.section) ?? []), c]);
    return by;
  }, [page.claims]);

  async function rewrite(section: string, claims: EvaluatedClaim[]) {
    const instructions = `Back every claim with the research evidence, or remove it. Claims without evidence: ${claims.map((c) => `"${c.claim.slice(0, 160)}" (${CLAIM_VERDICT_LABELS[c.verdict].toLowerCase()})`).join("; ")}`.slice(0, 1500);
    if (!window.confirm(`Rewrite the section "${section}"? Only this section changes; the model run uses your AI budget.`)) return;
    setBusy(`rewrite:${section}`);
    setMsg(null);
    try {
      const res = await fetch(`/api/admin/seo/calendar/${item.id}/sections`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ headings: [section], instructions }) });
      const data = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[] };
      setMsg(res.ok ? { ok: true, text: `Rewriting "${section}". The post is checked again once it is saved.` } : { ok: false, text: data.error ?? `Request failed (${res.status})`, issues: data.issues });
      router.refresh();
    } finally {
      setBusy(null);
    }
  }

  if (!report.run) return null;
  const total = Object.entries(counts).filter(([k]) => k !== "blocking").reduce((n, [, v]) => n + (v ?? 0), 0);
  return (
    <Card className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold text-fg">Claims and evidence</h2>
        <p className="text-xs text-fg-subtle">
          {total} claim{total === 1 ? "" : "s"}
          {CLAIM_VERDICTS.filter((v) => counts[v]).map((v) => ` · ${counts[v]} ${CLAIM_VERDICT_LABELS[v].toLowerCase()}`)}
          {counts.blocking ? ` · ${counts.blocking} blocking` : ""}
        </p>
      </div>
      <p className="text-sm text-fg-muted">
        Each figure, version, date, production or first-hand claim, matched against the evidence on record: research quotes, source excerpts, Lab output and the author&apos;s notes. A model&apos;s opinion is never counted as evidence.
      </p>
      {total > 0 && (
        <label className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
          Show
          <select
            className="rounded border border-line bg-surface px-2 py-1 text-sm text-fg"
            value={filter}
            disabled={busy !== null}
            onChange={(e) => {
              const next = e.target.value as Filter;
              setFilter(next);
              void load(next, 0);
            }}
          >
            <option value="">All claims</option>
            <option value="blocking">Blocking approval</option>
            {CLAIM_VERDICTS.map((v) => (
              <option key={v} value={v}>
                {CLAIM_VERDICT_LABELS[v]}
              </option>
            ))}
          </select>
        </label>
      )}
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
      {rewritable && sections.size > 0 && (
        <div className="flex flex-wrap gap-2">
          {[...sections].map(([section, claims]) => (
            <Button key={section} type="button" variant="secondary" disabled={busy !== null} onClick={() => rewrite(section, claims)}>
              {busy === `rewrite:${section}` ? "Starting…" : `Rewrite “${section.slice(0, 40)}”`}
            </Button>
          ))}
        </div>
      )}
      {page.claims.length === 0 ? (
        <p className="text-sm text-fg-subtle">{total ? "No claim matches this filter." : "No material factual claim was found in this version."}</p>
      ) : (
        <ul className="divide-y divide-line">
          {page.claims.map((c) => (
            <li key={c.key} className="space-y-1 py-3 text-sm">
              <p className="flex flex-wrap items-center gap-2">
                <span className={`inline-block rounded px-1.5 py-0.5 text-xs font-semibold ${VERDICT_CLS[c.verdict]}`}>{CLAIM_VERDICT_LABELS[c.verdict]}</span>
                {c.blocking && <span className="rounded bg-red-600 px-1.5 py-0.5 text-xs font-semibold text-white">Blocks approval</span>}
                <span className="text-xs text-fg-subtle">
                  {c.kinds.map((k) => KIND_LABELS[k] ?? k).join(", ")} · confidence {c.confidence}
                  {c.section ? ` · ${c.section}` : ""}
                  {c.applicableVersion ? ` · version ${c.applicableVersion}` : ""}
                </span>
              </p>
              <p className="text-fg [overflow-wrap:anywhere]">“{c.claim}”</p>
              <p className="text-fg-muted">{c.reason}</p>
              {c.evidence && (
                <p className="text-xs text-fg-subtle [overflow-wrap:anywhere]">
                  {EVIDENCE_LABELS[c.evidence.kind] ?? c.evidence.kind}: “{c.evidence.excerpt.slice(0, 240)}
                  {c.evidence.excerpt.length > 240 ? "…" : ""}”{c.evidence.stale ? " (stale)" : ""}
                </p>
              )}
              {c.sourceUrl && (
                <p className="text-xs [overflow-wrap:anywhere]">
                  <a className="text-accent underline" href={c.sourceUrl} target="_blank" rel="noreferrer noopener">
                    {c.sourceUrl}
                  </a>
                </p>
              )}
              {c.review && (
                <p className="text-xs text-fg-subtle">
                  {c.review.decision === "accepted" ? "Accepted" : "Rejected"} by {c.review.by}
                  {c.review.note ? `: ${c.review.note}` : ""}
                </p>
              )}
              {c.material && (
                <div className="flex flex-wrap gap-2 pt-1">
                  {c.review?.decision !== "accepted" && (
                    <Button type="button" variant="secondary" disabled={busy !== null} onClick={() => decide(c, "accepted")}>
                      {busy === c.key ? "Saving…" : "Accept"}
                    </Button>
                  )}
                  {c.review?.decision !== "rejected" && (
                    <Button type="button" variant="secondary" disabled={busy !== null} onClick={() => decide(c, "rejected")}>
                      Reject
                    </Button>
                  )}
                  {c.review && (
                    <Button type="button" variant="secondary" disabled={busy !== null} onClick={() => decide(c, "clear")}>
                      Clear decision
                    </Button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {page.total > PAGE && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
          <Button type="button" variant="secondary" disabled={busy !== null || page.offset === 0} onClick={() => load(filter, Math.max(page.offset - PAGE, 0))}>
            Previous
          </Button>
          <span>
            {page.offset + 1}–{Math.min(page.offset + PAGE, page.total)} of {page.total}
          </span>
          <Button type="button" variant="secondary" disabled={busy !== null || page.offset + PAGE >= page.total} onClick={() => load(filter, page.offset + PAGE)}>
            Next
          </Button>
        </div>
      )}
    </Card>
  );
}
