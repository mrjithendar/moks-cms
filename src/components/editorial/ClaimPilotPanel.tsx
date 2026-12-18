import { Card } from "@/components/admin/ui";
import { Alert } from "@/components/ui/form";
import { COVERAGE_STATE_WORDS, coverageLines, reasonWords, VERDICT_WORDS, type PilotVerdict, type PilotView } from "@/lib/editorial/claim-pilot";
import { ClaimPilotActions } from "./ClaimPilotActions";

/**
 * KAN-238: "Claim verification (pilot)" on a draft's review page (server-rendered; the buttons are ClaimPilotActions).
 * The latest result of claim_verification_flow: its status, whether it is for the draft as it is now, and each claim's
 * verdict with its evidence. A provider failure (unavailable, timeout, disabled, error) is shown as such, never as
 * missing evidence. KAN-251: how many of the selected claims were checked, and whether none were selected, the
 * extraction limit was reached or the time budget ran out. Styled like Claims and evidence (ClaimEvidence).
 */

const VERDICT_CLS: Record<PilotVerdict, string> = {
  supported: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  contradicted: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
  insufficient_evidence: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
};
const STANCE_WORDS: Record<string, string> = { supports: "supports the claim", contradicts: "contradicts the claim" };
const VERDICTS: PilotVerdict[] = ["supported", "contradicted", "insufficient_evidence"];

const dt = (iso: string) => new Date(iso).toISOString().replace("T", " ").slice(0, 16) + " UTC";
const short = (revision: string | null) => (revision ? revision.replace(/^sha256:/, "").slice(0, 12) : "none");

export function ClaimPilotPanel({ draftId, view }: { draftId: string; view: PilotView }) {
  const r = view.latest;
  const total = r ? VERDICTS.reduce((n, v) => n + r.counts[v], 0) : 0;
  return (
    <Card className="space-y-3" id="claim-verification">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold text-fg">Claim verification (pilot)</h2>
        <p className="text-xs text-fg-subtle">
          {view.optedIn ? `In the pilot${view.optedInBy ? ` (opted in by ${view.optedInBy}${view.optedInAt ? `, ${dt(view.optedInAt)}` : ""})` : ""}` : "Not in the pilot"}
        </p>
      </div>
      <p className="text-sm text-fg-muted">
        The CrewAI verification step checks this draft&apos;s claims against the knowledge base through moks-rag&apos;s claim verifier and shows each verdict with its evidence. It never edits, approves or publishes the draft.
        {view.optedIn ? " Publishing is off while the draft is in the pilot: end its pilot to publish it." : ""}
      </p>
      {!view.enabled && <Alert tone="info">The claim verification pilot is switched off (Settings → AI & SEO → ML & retrieval → Claim verification pilot). Results already stored are shown; a draft still in the pilot can be taken out of it.</Alert>}
      {view.enabled && !view.eligible && !view.optedIn && <p className="text-sm text-fg-subtle">Only the newest draft of an unpublished Calendar article, with its text written, can join the pilot.</p>}
      <ClaimPilotActions draftId={draftId} enabled={view.enabled} eligible={view.eligible} optedIn={view.optedIn} />
      {!r ? (
        <p className="text-sm text-fg-subtle">{view.optedIn ? "No result yet: the check is running, or Verify again starts it." : "No result yet."}</p>
      ) : (
        <div className="space-y-3">
          {r.stale && (
            <Alert tone="info">
              Stale: these results are for an earlier revision ({short(r.revision)}); the draft is now {short(view.currentRevision)}. Verify again to check this version.
            </Alert>
          )}
          {r.failure ? (
            <Alert tone="error">{r.failureText}</Alert>
          ) : (
            <div className="space-y-1" data-coverage-state={r.state}>
              <p className="text-xs text-fg-subtle">
                {COVERAGE_STATE_WORDS[r.state]} · {total} selected claim{total === 1 ? "" : "s"}
                {VERDICTS.filter((v) => r.counts[v]).map((v) => ` · ${r.counts[v]} ${VERDICT_WORDS[v].toLowerCase()}`)}
              </p>
              {coverageLines(r.state, r.coverage).map((line) => (
                <p key={line} className="text-sm text-fg-muted">
                  {line}
                </p>
              ))}
            </div>
          )}
          <p className="text-xs text-fg-subtle">
            Checked {dt(r.createdAt)}
            {r.latencyMs !== null ? ` · ${(r.latencyMs / 1000).toFixed(1)} s` : ""}
            {r.costUsd !== null ? ` · LiteLLM cost $${r.costUsd.toFixed(4)}` : ""}
            {r.llmCalls !== null ? ` · ${r.llmCalls} model call${r.llmCalls === 1 ? "" : "s"}` : ""}
            {r.tokens !== null ? ` · ${r.tokens.toLocaleString("en")} tokens` : ""}
            {r.model ? ` · ${r.model}` : ""}
            {r.verifier ? ` · ${r.verifier}` : ""}
            {view.results > 1 ? ` · ${view.results} results in all` : ""}
          </p>
          {r.claims.length > 0 && (
            <ul className="divide-y divide-line">
              {r.claims.map((c, i) => (
                <li key={`${i}:${c.claim_id}`} className="space-y-1 py-3 text-sm">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className={`inline-block rounded px-1.5 py-0.5 text-xs font-semibold ${VERDICT_CLS[c.verdict]}`}>{VERDICT_WORDS[c.verdict]}</span>
                    {c.reason && <span className="text-xs text-fg-subtle">{reasonWords(c.reason)}</span>}
                  </p>
                  <p className="text-fg [overflow-wrap:anywhere]">“{c.text}”</p>
                  {c.rationale && <p className="text-fg-muted">{c.rationale}</p>}
                  {c.citations.length > 0 && (
                    <ul className="space-y-1 pl-3">
                      {c.citations.map((e, j) => (
                        <li key={`${j}:${e.citation_id}`} className="text-xs text-fg-subtle [overflow-wrap:anywhere]">
                          <span className="font-medium text-fg-muted">{e.title ?? e.doc_id}</span> ({STANCE_WORDS[e.stance] ?? e.stance}): “{e.excerpt.slice(0, 400)}
                          {e.excerpt.length > 400 ? "…" : ""}”
                          {e.source_url?.startsWith("https://") && (
                            <>
                              {" "}
                              <a className="text-accent underline" href={e.source_url} target="_blank" rel="noopener noreferrer">
                                source
                              </a>
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Card>
  );
}
