"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Card } from "@/components/admin/ui";
import { SaveBar } from "@/components/admin/SaveBar";
import { Alert, Field, Input } from "@/components/ui/form";
import { MIN_CREDIBILITY_DEFAULT, RESEARCHER_MAX_TOKENS_DEFAULT, RESEARCHER_MAX_TOKENS_MAX, RESEARCHER_MAX_TOKENS_MIN, WEB_SEARCHES_MAX, type ResearchSettings } from "@/lib/editorial/research-policy";

const numOrNull = (v: string) => (v.trim() === "" ? null : Number(v));

/**
 * Editorial → Editorial Settings → Writing → Research → Research checks (D-152): how many independent sources an article's research brief
 * must rest on before it is written. When research falls short nothing is written and the calendar item
 * shows "Research failed" with what was missing. The researcher's output limit (D-189) bounds the research brief; web
 * search (D-191) lets the researcher find sources on Google, where only official ones count.
 */
export function ResearchChecksCard({ initial }: { initial: ResearchSettings }) {
  const router = useRouter();
  const [minSources, setMinSources] = useState(initial.minSources?.toString() ?? "");
  const [minNews, setMinNews] = useState(initial.minSourcesNews?.toString() ?? "");
  const [maxTokens, setMaxTokens] = useState(String(initial.researcherMaxTokens));
  const [webSearch, setWebSearch] = useState(initial.webSearch);
  const [maxSearches, setMaxSearches] = useState(initial.webSearchMaxPerRun?.toString() ?? "");
  const [minCredibility, setMinCredibility] = useState(String(initial.minCredibility));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; issues?: string[] } | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/admin/editorial/research", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ minSources: numOrNull(minSources), minSourcesNews: numOrNull(minNews), researcherMaxTokens: numOrNull(maxTokens) ?? RESEARCHER_MAX_TOKENS_DEFAULT, webSearch, webSearchMaxPerRun: numOrNull(maxSearches), minCredibility: numOrNull(minCredibility) ?? MIN_CREDIBILITY_DEFAULT }) });
      const data = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[] };
      if (!res.ok) setMsg({ ok: false, text: data.error ?? `Request failed (${res.status})`, issues: data.issues });
      else {
        setMsg({ ok: true, text: "Saved. The next draft uses it." });
        router.refresh();
      }
    } catch {
      setMsg({ ok: false, text: "Could not reach the server." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-6">
      <Card>
        <fieldset className="space-y-4">
          <legend className="text-base font-semibold text-fg">Before writing</legend>
          <p className="text-sm text-fg-muted">
            The researcher marks each fact as confirmed (an official source, or two independent sources), reported (one secondary source) or unconfirmed, with its date, and the writer presents them that way. A fact counts as verified only when a page the researcher actually read says it: a link alone is not enough. Before the writer starts, the research must have read enough independent sources (distinct sites; for news, the outlets that reported it count too). If it has not, the researcher tries once more; if it still falls short, nothing is written and the calendar item shows <strong>Research failed</strong> with what was missing. Articles built on your own first-hand notes, and revisions of an existing draft, are not held to a minimum.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Independent sources for an article" htmlFor="min-sources" optional hint="Empty: no minimum (the reviewer still flags unsourced claims).">
              <Input id="min-sources" type="number" inputMode="numeric" min={1} max={20} value={minSources} onChange={(e) => setMinSources(e.target.value)} />
            </Field>
            <Field label="Independent sources for time-sensitive news" htmlFor="min-news" optional hint="Empty: the article minimum, and at least one: news is never written from nothing.">
              <Input id="min-news" type="number" inputMode="numeric" min={1} max={20} value={minNews} onChange={(e) => setMinNews(e.target.value)} />
            </Field>
            <Field
              label="Lowest source credibility score"
              htmlFor="min-credibility"
              hint={`Each source gets a score from 0 to 100: its kind (official documentation first), whether its site is about the product, whether it documents the version the article names, how recent it is, whether the researcher read it, and whether other sites agree. In an AI draft, a claim backed only by sources below this score is not verified and blocks approval until a better source is cited or a person accepts it. 0–100; empty: ${MIN_CREDIBILITY_DEFAULT}.`}
            >
              <Input id="min-credibility" className="w-40" type="number" inputMode="numeric" min={0} max={100} step={1} value={minCredibility} onChange={(e) => setMinCredibility(e.target.value)} />
            </Field>
          </div>
        </fieldset>
      </Card>
      <Card>
        <fieldset className="space-y-3">
          <legend className="text-base font-semibold text-fg">How calendar articles are drafted</legend>
          <p className="text-sm text-fg-muted">
            Every calendar article is researched first: the Editorial Researcher stores a research brief (sources with titles, dates and reliability, verified claims, conflicts and gaps), the Content Writer writes the article and its search fields from that brief only, and the images are made and recorded with their alt text, caption and credit. Improve and Regenerate go the same way with your comments. Nothing is published here: your publishing policy decides.
          </p>
          <Field
            label="Researcher output limit (tokens)"
            htmlFor="researcher-max-tokens"
            hint={`The most the Editorial Researcher may write for one research brief. It is told this limit and asked for a brief that fits; a brief cut off at the limit fails the research (“researcher truncated”) and nothing is written, so raise it when that happens. A higher limit can cost more per brief. ${RESEARCHER_MAX_TOKENS_MIN.toLocaleString("en")}–${RESEARCHER_MAX_TOKENS_MAX.toLocaleString("en")}; empty: ${RESEARCHER_MAX_TOKENS_DEFAULT.toLocaleString("en")}, the limit it always had.`}
          >
            <Input id="researcher-max-tokens" className="w-40" type="number" inputMode="numeric" min={RESEARCHER_MAX_TOKENS_MIN} max={RESEARCHER_MAX_TOKENS_MAX} step={1} value={maxTokens} onChange={(e) => setMaxTokens(e.target.value)} />
          </Field>
        </fieldset>
      </Card>
      <Card>
        <fieldset className="space-y-3">
          <legend className="text-base font-semibold text-fg">Search the web</legend>
          <label className="flex items-start gap-2 text-sm text-fg">
            <input type="checkbox" checked={webSearch} onChange={(e) => setWebSearch(e.target.checked)} className="mt-1" />
            <span>
              Let the researcher search Google for sources
              <span className="block text-fg-muted">
                On: during research, the Editorial Researcher searches Google (DataForSEO, so every search counts against the DataForSEO monthly budget in Settings → Integrations → DataForSEO) and may read any page in its results, besides the built-in documentation sites. It confirms a vendor&apos;s official site by asking Google for the vendor&apos;s name (the first result that is not Wikipedia, social media, code hosting or a Q&amp;A site). Only official sources it finds this way count towards the minimums above: the documentation sites and confirmed vendor sites; blogs and news sites it found can be read but are not counted. Off: it reads only the documentation sites, as before. Needs DataForSEO switched on with its credentials.
              </span>
            </span>
          </label>
          <Field label="Web searches per research" htmlFor="web-searches" optional hint={`The most Google searches one research may make (1–${WEB_SEARCHES_MAX}). Empty: no limit beyond the DataForSEO monthly budget.`}>
            <Input id="web-searches" className="w-40" type="number" inputMode="numeric" min={1} max={WEB_SEARCHES_MAX} step={1} value={maxSearches} onChange={(e) => setMaxSearches(e.target.value)} />
          </Field>
        </fieldset>
      </Card>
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
      <SaveBar label={busy ? "Saving…" : "Save research checks"} what="research checks" busy={busy} />
    </form>
  );
}
