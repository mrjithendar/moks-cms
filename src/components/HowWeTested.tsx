import { ChevronDown } from "@/components/icons";
import { formatDate } from "@/lib/dates";
import type { PublicVerification } from "@/lib/editorial/verification-summary";

/**
 * "How we tested this" (Phase 10, D-349): an expandable section at the end of an article whose code examples ran in the
 * lab. Says when, where, with which versions, how many examples were tested and what is known not to be covered, with
 * each example's sanitized evidence. Makes an article-wide claim ("all examples passed") only when every runnable
 * example passed; otherwise it says how many did. A pass the lab signed before KAN-182 (command and exit code only)
 * is marked "partial attestation".
 */
export function HowWeTested({ v }: { v: PublicVerification }) {
  const date = v.verifiedAt ? formatDate(v.verifiedAt) : null;
  const headline = v.allPassed
    ? `All ${v.examples} code example${v.examples === 1 ? "" : "s"} passed when we last ran ${v.examples === 1 ? "it" : "them"}${date ? ` on ${date}` : ""}.`
    : `${v.passed} of ${v.examples} code example${v.examples === 1 ? "" : "s"} passed in our test lab${date ? `, last checked ${date}` : ""}.`;
  return (
    <section aria-labelledby="how-we-tested" className="mt-8 rounded-xl border border-line">
      <details className="group">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 sm:px-5 [&::-webkit-details-marker]:hidden">
          <span className="min-w-0">
            <span id="how-we-tested" className="block text-base font-semibold text-fg">
              How we tested this
            </span>
            <span className="mt-0.5 block text-sm text-fg-muted" data-testid="how-we-tested-headline">
              {headline}
            </span>
          </span>
          <ChevronDown className="h-4 w-4 shrink-0 text-fg-subtle transition-transform group-open:rotate-180" />
        </summary>
        <div className="space-y-5 border-t border-line px-4 pb-5 pt-4 text-[0.9375rem] leading-6 text-fg-muted sm:px-5">
          <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[max-content_minmax(0,1fr)]">
            {date && (
              <>
                <dt className="font-medium text-fg">Verified</dt>
                <dd>
                  <time dateTime={v.verifiedAt!}>{date}</time>
                </dd>
              </>
            )}
            {v.environments.length > 0 && (
              <>
                <dt className="font-medium text-fg">Environment</dt>
                <dd>{v.environments.join("; ")}</dd>
              </>
            )}
            {v.toolVersions.length > 0 && (
              <>
                <dt className="font-medium text-fg">Software</dt>
                <dd className="[overflow-wrap:anywhere]">{v.toolVersions.map((t) => `${t.name} ${t.version}`).join(", ")}</dd>
              </>
            )}
            <dt className="font-medium text-fg">Examples tested</dt>
            <dd>
              {v.tested} of {v.examples}, {v.passed} passed
            </dd>
          </dl>
          {v.limitations.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold text-fg">Known limitations</h3>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                {v.limitations.map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            </div>
          )}
          <div>
            <h3 className="text-sm font-semibold text-fg">Evidence</h3>
            <ol className="mt-2 space-y-3">
              {v.evidence.map((e, i) => (
                <li key={`${i}-${e.command}`} className="rounded-lg border border-line p-3">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                    <span className="font-medium text-fg">
                      Example {i + 1} · {e.category}
                    </span>
                    <span className={e.outcome === "passed" ? "text-success" : e.outcome === "failed" ? "text-danger" : "text-fg-subtle"}>{e.outcomeLabel}</span>
                    {e.attestation === "partial" && (
                      <span className="text-fg-subtle" data-testid="partial-attestation">
                        partial attestation
                      </span>
                    )}
                    {e.exitStatus !== null && <span className="text-fg-subtle">exit {e.exitStatus}</span>}
                    {e.verifiedAt && <span className="text-fg-subtle">{formatDate(e.verifiedAt)}</span>}
                  </div>
                  <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-surface-muted p-2 font-mono text-xs text-fg [overflow-wrap:anywhere]">{e.command}</pre>
                  {e.output && <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-surface-muted p-2 font-mono text-xs text-fg-muted [overflow-wrap:anywhere]">{e.output}</pre>}
                </li>
              ))}
            </ol>
          </div>
        </div>
      </details>
    </section>
  );
}
