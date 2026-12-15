/**
 * No fake technical evidence (Phase 09, D-348). Terminal output, console screenshots, monitoring dashboards and metric
 * charts are evidence: on this site they come only from a genuine run (the Lab's recordings and terminal captures,
 * output-blocks.ts and storeDraftMedia) or from data the site holds, never from an image model, which would invent the
 * commands, numbers and timestamps. Pure and client-safe.
 *
 * - `fakeEvidenceRequest`: a person's image or video request that asks a model to depict such evidence is refused with
 *   the reason and where genuine evidence comes from.
 * - `NO_FAKE_EVIDENCE`: the clause the site's own article-image prompt carries (the section's text may talk about
 *   kubectl output or a Grafana panel; the picture must still not pretend to show it).
 * - `evidenceImageIssue`: an AI-generated image whose alt text or title presents it as a screenshot or real output.
 */

/** What a request asks a model to draw: a screenshot, terminal, console, log, dashboard or metric chart. */
const DEPICT =
  /\b(screen ?shots?|screen ?captures?|terminal (window|screen|session|output)s?|console (window|screen|output|log)s?|command[- ]line output|cli output|shell output|(kubectl|docker|terraform|helm|aws|git)\b[\w\s-]{0,30}?\boutput|(output|logs?) (in|on) an? (terminal|console)|log (output|lines?|files?)|stack ?traces?|(grafana|kibana|datadog|prometheus|cloudwatch|monitoring|metrics?|observability) (dashboard|panel|graph|chart|screen)s?|dashboards? (showing|with|of) (metrics|cpu|memory|latency|errors|traffic|requests)|(cpu|memory|latency|error[- ]rate|throughput|traffic) (graph|chart|plot)s?|benchmark (results?|chart|graph)s?)\b/i;

/** Phrases that say the image is not real output (an icon of a terminal, an abstract dashboard motif). */
const ABSTRACT = /\b(icon|abstract|symbol(ic)?|stylized|stylised|motif|metaphor)\b/i;

export const GENUINE_EVIDENCE_HINT =
  "Screenshots, terminal and console output, dashboards and metric charts must come from a real run: record the command in the Lab (the editor's Record now) or use a terminal capture, not an image model.";

/** The prompts the site writes itself from an article (simple.ts): its own section text is not the person's ask. */
const SITE_TEMPLATE = /^(Editorial cover illustration for|Illustration for a section of) a technology article titled /;
export const isSiteTemplatePrompt = (prompt: string) => SITE_TEMPLATE.test(prompt.trim());

/** The reason a request is refused, or null. Abstract or iconic depictions ("a terminal icon") are allowed. */
export function fakeEvidenceRequest(prompt: string | null | undefined): string | null {
  const p = (prompt ?? "").replace(/\s+/g, " ").trim();
  if (!p) return null;
  const m = DEPICT.exec(p);
  if (!m) return null;
  // "terminal icon", "abstract dashboard motif": an idea, not evidence.
  const around = p.slice(Math.max(0, m.index - 40), m.index + m[0].length + 40);
  if (ABSTRACT.test(around)) return null;
  return `An image model cannot make "${m[0]}": it would invent the output. ${GENUINE_EVIDENCE_HINT}`;
}

/** Added to the site's own article-image prompt (simple.ts inlinePrompt). */
export const NO_FAKE_EVIDENCE = "screenshots, terminal windows, logs, dashboards or charts";

const CLAIMS_REAL = /\b(screen ?shot|screen ?capture|terminal output|console output|command output|captured output|dashboard|grafana|real output|actual output)\b/i;

/** An AI-generated image presented as a screenshot or real output (its alt text or title says so). */
export function evidenceImageIssue(m: { alt?: string | null; title?: string | null; aiGenerated: boolean; labCapture?: boolean }): string | null {
  if (!m.aiGenerated || m.labCapture) return null;
  const text = `${m.alt ?? ""} ${m.title ?? ""}`;
  return CLAIMS_REAL.test(text) ? "An AI-generated image is described as a screenshot or real output: replace it with a Lab capture or describe it as an illustration." : null;
}
