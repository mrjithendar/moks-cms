import { OPPORTUNITY_FACTOR_INFO, OPPORTUNITY_FACTORS } from "@/lib/editorial/ranking-policy";
import { TOPIC_OUTCOME_LABELS, type CheckResult, type TopicAssessment as Assessment } from "@/lib/editorial/opportunity";

/**
 * D-343: what validation found about one topic, inside its Details (Topics list and the Calendar record): the outcome,
 * the topic record, the opportunity score factor by factor (no data is shown as no data, never as 0) and the twelve
 * checks. Server-rendered, no state; nothing here changes the topic.
 */

const pct = (x: number) => `${Math.round(x * 100)}%`;
const RESULT: Record<CheckResult, { mark: string; tone: string; label: string }> = {
  pass: { mark: "✓", tone: "text-success-strong", label: "pass" },
  warning: { mark: "!", tone: "text-warning-strong", label: "warning" },
  fail: { mark: "✗", tone: "text-danger-strong", label: "fail" },
  unavailable: { mark: "–", tone: "text-fg-subtle", label: "no data" },
};

export function TopicAssessment({ a }: { a: Assessment }) {
  const r = a.record;
  const o = a.opportunity;
  const recordRows = r
    ? ([
        ["Primary keyword", r.primaryKeyword],
        ["Secondary keywords", r.secondaryKeywords.join(", ") || null],
        ["Category", r.suggestedCategory],
        ["Search intent", r.searchIntent],
        ["Audience", r.targetAudience],
        ["Angle", r.articleAngle],
        ["Content type", r.recommendedContentType],
      ].filter(([, v]) => v) as [string, string][])
    : [];
  if (!r && !o && !a.checks.length && !a.editorDecision) return <p>Outcome: {TOPIC_OUTCOME_LABELS[a.outcome]}.</p>;
  return (
    <div className="space-y-2">
      <p>
        Outcome: <span className="font-medium text-fg">{TOPIC_OUTCOME_LABELS[a.outcome]}</span>
        {a.emerging && " · emerging topic (missing search history is not held against it)"}
      </p>
      {a.editorDecision && (
        <p className="[overflow-wrap:anywhere]">
          {a.editorDecision.action === "override" ? "Added anyway" : "Rejected"} by {a.editorDecision.by}
          {a.editorDecision.reason ? `: ${a.editorDecision.reason}` : ""} (validation had said {TOPIC_OUTCOME_LABELS[a.editorDecision.from.outcome] ?? a.editorDecision.from.outcome}).
        </p>
      )}
      {recordRows.length > 0 && (
        <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-0.5">
          {r?.improvedTitle && r.improvedTitle !== r.originalTitle && (
            <>
              <dt>Improved title</dt>
              <dd className="[overflow-wrap:anywhere]">{r.improvedTitle}</dd>
            </>
          )}
          {recordRows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt>{k}</dt>
              <dd className="[overflow-wrap:anywhere]">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {o && a.factors && (
        <div>
          <p className="font-medium text-fg">
            Opportunity {o.score === null ? "not scored" : pct(o.score)}
            <span className="font-normal text-fg-muted"> · data for {pct(o.coverage)} of the weight</span>
          </p>
          <ul className="mt-1 space-y-0.5">
            {OPPORTUNITY_FACTORS.map((k) => {
              const f = a.factors![k];
              return (
                <li key={k} className="[overflow-wrap:anywhere]">
                  <span className="text-fg">{OPPORTUNITY_FACTOR_INFO[k].label}:</span>{" "}
                  {f.value === null ? <span className="italic">no data, left out</span> : <>{pct(f.value)}{f.status === "judged" ? " (judged)" : ""} · adds {pct(o.contributions[k])}</>}
                  {f.basis ? <span className="text-fg-subtle"> · {f.basis}</span> : null}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {a.checks.length > 0 && (
        <div>
          <p className="font-medium text-fg">Checks</p>
          <ul className="mt-1 space-y-0.5">
            {a.checks.map((c) => (
              <li key={c.key} className="[overflow-wrap:anywhere]">
                <span className={RESULT[c.result].tone} aria-label={RESULT[c.result].label}>
                  {RESULT[c.result].mark}
                </span>{" "}
                <span className="text-fg">{c.label}:</span> {c.detail}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
