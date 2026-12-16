"use client";

import { useState } from "react";
import {
  CLAIM_FILTERS,
  CREDIBILITY_FACTOR_LABELS,
  FILTER_LABELS,
  linkable,
  SUPPORT_LABELS,
  TIER_LABELS,
  type ClaimFilter,
  type ClaimPage,
  type ClaimView,
  type ResearchOverview,
  type SourceView,
} from "@/lib/editorial/research-evidence";

/**
 * The latest research brief of a calendar item (Phase 07, D-361): what the research asked and found, which claims the
 * retrieved text supports, and the evidence records behind each (excerpt, source, tier, version, retrieval time). One
 * list with a filter, paged on the server: no tabs. Read only.
 */

const SUPPORT_CLS: Record<ClaimView["support"], string> = {
  supported: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  contradicted: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
  conflicting_sources: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
  partial: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  unsupported: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
  not_retrieved: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
  no_source: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
  unassessed: "bg-surface-muted text-fg-muted",
};
/** KAN-175: a conflict the evidence check found blocks the claim until a person decides; a model-reported one is a note. */
const CONFLICT_ORIGIN: Record<string, string> = { deterministic: "Sources disagree (found by the evidence check, a person decides)", model_reported: "Reported by the researcher" };
const STATUS_LABELS: Record<ResearchOverview["status"], string> = { complete: "Complete", insufficient: "Insufficient sources", failed: "Failed" };
const PAGE = 20;

const when = (iso: string | null, tz: string) =>
  iso ? new Date(iso).toLocaleString("en-GB", { timeZone: tz, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }) : "";

function Source({ s, url }: { s: SourceView | null; url?: string }) {
  const target = s?.url ?? url ?? "";
  const href = linkable(target);
  const label = s?.title || target;
  return (
    <span className="[overflow-wrap:anywhere]">
      {href ? (
        <a className="link" href={href} target="_blank" rel="noopener noreferrer">
          {label}
        </a>
      ) : (
        label
      )}
      {s && (s.tier || s.version || s.stale || s.credibility) && (
        <span className="text-fg-subtle">
          {" "}
          ({[s.tier && TIER_LABELS[s.tier], s.version && `version ${s.version}`, s.stale && "stale", s.credibility && `credibility ${s.credibility.score}`].filter(Boolean).join(", ")})
        </span>
      )}
    </span>
  );
}

function Claim({ c, tz }: { c: ClaimView; tz: string }) {
  return (
    <li className="rounded-md border border-line px-3 py-2">
      <div className="flex flex-wrap items-start gap-2">
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${SUPPORT_CLS[c.support]}`}>{SUPPORT_LABELS[c.support]}</span>
        <span className="text-fg [overflow-wrap:anywhere]">{c.claim}</span>
      </div>
      {c.note && <p className="mt-1 text-xs text-fg-subtle [overflow-wrap:anywhere]">{c.note}</p>}
      {c.evidence.length > 0 ? (
        <ul className="mt-2 space-y-2">
          {c.evidence.map((e) => (
            <li key={e.id} className="border-l-2 border-line pl-2 text-xs">
              <p>
                <span className="font-mono text-fg-subtle">{e.id}</span> · {SUPPORT_LABELS[e.status] ?? e.status} · <Source s={e.source} url={e.url} />
                {e.retrievedAt && <span className="text-fg-subtle"> · retrieved {when(e.retrievedAt, tz)}</span>}
              </p>
              {e.excerpt ? <blockquote className="mt-1 italic text-fg-muted [overflow-wrap:anywhere]">“{e.excerpt}”</blockquote> : <p className="mt-1 text-fg-subtle">No retrieved text matched this claim.</p>}
              {e.versionMismatch && <p className="mt-1 text-warning-strong">Version mismatch: {e.versionMismatch}</p>}
              {e.duplicateOf && <p className="mt-1 text-fg-subtle">Same excerpt as {e.duplicateOf}.</p>}
            </li>
          ))}
        </ul>
      ) : c.cited.length > 0 ? (
        <p className="mt-1 text-xs">
          Cited:{" "}
          {c.cited.map((s, i) => (
            <span key={s.id}>
              {i > 0 && "; "}
              <Source s={s} />
            </span>
          ))}
          {c.support !== "unassessed" && <span className="text-fg-subtle"> · no evidence record for this claim</span>}
        </p>
      ) : (
        <p className="mt-1 text-xs text-fg-subtle">No source.</p>
      )}
    </li>
  );
}

/**
 * KAN-172 (D-379): each scored source with its credibility score and the points each factor gave it, weakest first, so
 * an editor sees why a claim backed only by a weak source is not verified. A list, not a table: it wraps on a phone.
 */
function CredibilityList({ c }: { c: NonNullable<ResearchOverview["credibility"]> }) {
  return (
    <div>
      <p>
        <span className="font-medium text-fg">Source credibility</span> (0–100): {c.min} to {c.max}, median {c.median}
        {c.minimum !== null && (c.belowMinimum > 0 ? ` · ${c.belowMinimum} below the minimum of ${c.minimum}: they cannot verify a claim in an AI draft on their own` : ` · all at or above the minimum of ${c.minimum}`)}
      </p>
      <ul className="mt-1 space-y-1">
        {c.sources.map((s) => {
          const low = c.minimum !== null && s.credibility!.score < c.minimum;
          return (
            <li key={s.id} className="[overflow-wrap:anywhere]">
              <span className={low ? "font-medium text-danger" : "font-medium text-fg"}>{s.credibility!.score}</span> <Source s={s} />
              <span className="block text-fg-subtle">
                {Object.entries(s.credibility!.factors)
                  .map(([k, v]) => `${CREDIBILITY_FACTOR_LABELS[k] ?? k} ${v}`)
                  .join(" · ")}
                {s.credibility!.corroboratingHosts?.length ? ` · agreed by ${s.credibility!.corroboratingHosts.join(", ")}` : ""}
                {s.credibility!.contradictingHosts?.length ? ` · contradicted by ${s.credibility!.contradictingHosts.join(", ")}` : ""}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function ResearchEvidence({ calendarId, overview, first, tz }: { calendarId: string; overview: ResearchOverview; first: ClaimPage; tz: string }) {
  const o = overview;
  const [page, setPage] = useState<ClaimPage>(first);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load(filter: ClaimFilter | null, offset: number) {
    setBusy(true);
    setError(null);
    try {
      const q = new URLSearchParams({ limit: String(PAGE), offset: String(offset), ...(filter ? { filter } : {}) });
      const res = await fetch(`/api/admin/editorial/calendar/${calendarId}/research/evidence?${q}`);
      const data = (await res.json().catch(() => ({}))) as ClaimPage & { error?: string };
      if (!res.ok) setError(data.error ?? `Could not load the claims (${res.status}).`);
      else setPage(data);
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }

  const end = page.offset + page.claims.length;
  return (
    <div className="space-y-3">
      <p>
        <span className="font-medium text-fg">Research brief: {STATUS_LABELS[o.status]}</span> · {when(o.researchedAt, tz)} · {o.verified} of {o.claims} claim(s) verified · {o.sources} source(s)
        {o.evidenceRecords > 0 && ` · ${o.evidenceRecords} evidence record(s)`}
        {o.duplicateEvidenceRate !== null && o.duplicateEvidenceRate > 0 && ` · ${Math.round(o.duplicateEvidenceRate * 100)}% duplicate excerpts`}
      </p>
      {o.error && <p className="text-danger [overflow-wrap:anywhere]">{o.error}</p>}
      {!o.assessed && <p className="text-fg-subtle">This brief was stored before claims were checked against retrieved text, so its claims are not assessed. Research the item again to check them.</p>}
      {(o.audience || o.searchIntent) && (
        <p>
          {o.audience && <>Audience: {o.audience}</>}
          {o.audience && o.searchIntent && " · "}
          {o.searchIntent && <>Search intent: {o.searchIntent}</>}
        </p>
      )}
      {o.researchQuestions.length > 0 && (
        <div>
          <p className="font-medium text-fg">Research questions</p>
          <ul className="list-disc pl-4">
            {o.researchQuestions.map((q) => (
              <li key={q}>{q}</li>
            ))}
          </ul>
        </div>
      )}
      {o.sourcesByTier.length > 0 && <p>Sources by priority: {o.sourcesByTier.map((t) => `${t.tier ? TIER_LABELS[t.tier] : "Not classified"} ${t.count}`).join(" · ")}</p>}
      {o.credibility && <CredibilityList c={o.credibility} />}
      {(o.staleSources.length > 0 || o.versionMismatches.length > 0 || o.mixedVersions.length > 0) && (
        <div className="rounded-md border border-warning-line bg-warning-soft px-3 py-2 text-warning-strong">
          {o.staleSources.length > 0 && (
            <p>
              Stale source(s){o.staleAfterMonths ? ` (older than ${o.staleAfterMonths} months)` : ""}:{" "}
              {o.staleSources.map((s, i) => (
                <span key={s.id}>
                  {i > 0 && "; "}
                  <Source s={s} />
                </span>
              ))}
            </p>
          )}
          {o.versionMismatches.map((m) => (
            <p key={`${m.claimId}-${m.source?.id ?? ""}-${m.note}`} className="[overflow-wrap:anywhere]">
              Version mismatch{m.claim ? ` in “${m.claim}”` : ""}: {m.note}
            </p>
          ))}
          {o.mixedVersions.length > 0 && <p>Sources document different versions: {o.mixedVersions.join("; ")}</p>}
        </div>
      )}
      {o.conflicts.length > 0 && (
        <div>
          <p className="font-medium text-fg">Contradictory evidence</p>
          <ul className="list-disc pl-4">
            {o.conflicts.map((c, i) => (
              <li key={`${i}-${c.topic}`} className="[overflow-wrap:anywhere]">
                <span className="text-fg-subtle">{CONFLICT_ORIGIN[c.origin ?? ""] ?? "Reported by the researcher"}: </span>
                {c.topic}: {c.positions.map((p) => `“${p.claim}”`).join(" vs ")}
                {c.note && <span className="text-fg-subtle"> ({c.note})</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {o.gaps.length > 0 && (
        <div>
          <p className="font-medium text-fg">Unanswered questions</p>
          <ul className="list-disc pl-4">
            {o.gaps.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ul>
        </div>
      )}
      {o.claims > 0 && (
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-medium text-fg">Claims and evidence</p>
            <label className="text-xs">
              <span className="sr-only">Show claims</span>
              <select className="rounded-md border border-line bg-surface px-2 py-1 text-xs" value={page.filter ?? ""} disabled={busy} onChange={(e) => void load((e.target.value || null) as ClaimFilter | null, 0)}>
                <option value="">All claims ({o.claims})</option>
                {CLAIM_FILTERS.filter((f) => o.counts[f] > 0).map((f) => (
                  <option key={f} value={f}>
                    {FILTER_LABELS[f]} ({o.counts[f]})
                  </option>
                ))}
              </select>
            </label>
          </div>
          {error && <p className="mt-1 text-danger">{error}</p>}
          <ul className="mt-2 space-y-2" aria-busy={busy}>
            {page.claims.map((c) => (
              <Claim key={c.id} c={c} tz={tz} />
            ))}
          </ul>
          {page.total > page.claims.length && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
              <span>
                {page.offset + 1}–{end} of {page.total}
              </span>
              <button type="button" className="link" disabled={busy || page.offset === 0} onClick={() => void load(page.filter, Math.max(0, page.offset - PAGE))}>
                Previous
              </button>
              <button type="button" className="link" disabled={busy || end >= page.total} onClick={() => void load(page.filter, end)}>
                Next
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
