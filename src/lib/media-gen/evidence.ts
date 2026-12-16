/**
 * No fake technical evidence (Phase 09, D-348). Terminal output, console screenshots, monitoring dashboards and metric
 * charts are evidence: on this site they come only from a genuine run (the Lab's recordings and terminal captures,
 * output-blocks.ts and storeDraftMedia) or from data the site holds, never from an image model, which would invent the
 * commands, numbers and timestamps. Pure and client-safe.
 *
 * - `fakeEvidenceRequest`: a person's image or video request that asks a model to depict such evidence is refused with
 *   the reason and where genuine evidence comes from. A surface (terminal, prompt, monitor, dashboard) next to real
 *   output (a command, logs, errors, metrics, p99, 250 ms) counts as such a request, and a style word ("stylized",
 *   "abstract") never lets one through (Phase 15 review fix).
 * - `NO_FAKE_EVIDENCE`: the clause the site's own article-image prompt carries (the section's text may talk about
 *   kubectl output or a Grafana panel; the picture must still not pretend to show it).
 * - `evidenceImageIssue`: an AI-generated image whose alt text or title presents it as a screenshot or real output.
 */

/** What a request asks a model to draw: a screenshot, terminal, console, log, dashboard or metric chart. */
const DEPICT =
  /\b(screen ?shots?|screen ?captures?|terminal (window|screen|session|output)s?|console (window|screen|output|log)s?|command[- ]line output|cli output|shell output|(kubectl|docker|terraform|helm|aws|git)\b[\w\s-]{0,30}?\boutput|(output|logs?) (in|on) an? (terminal|console)|log (output|lines?|files?)|stack ?traces?|(grafana|kibana|datadog|prometheus|cloudwatch|monitoring|metrics?|observability) (dashboard|panel|graph|chart|screen)s?|dashboards? (showing|with|of) (metrics|cpu|memory|latency|errors|traffic|requests)|(cpu|memory|latency|error[- ]rate|throughput|traffic) (graph|chart|plot)s?|benchmark (results?|chart|graph)s?)\b/i;

/**
 * A surface that shows tool output: a terminal, shell or prompt, a console, an editor or IDE window, a monitor or
 * screen, a dashboard. On its own ("a laptop screen", "a car dashboard") it is not evidence; next to real output it is.
 */
const SURFACE =
  /\b(terminals?|consoles?|shells?|bash|zsh|powershell|cmd|command[- ]?lines?|cli|(?:bash|shell|zsh|terminal|command|cmd) prompts?|ide|code editors?|editor windows?|browser windows?|monitors?|screens?|displays?|laptops?|dashboards?|grafana|kibana|datadog|prometheus|cloudwatch)\b/i;

/**
 * Real tool output a model would have to invent: commands and the tools that print them, logs, errors, stack traces,
 * metrics and their figures (p99, 250 ms, 40%), alerts, results and readings.
 */
const OUTPUT =
  /\b(?:outputs?|logs?|log lines|errors?|error messages|exceptions?|stack ?traces?|tracebacks?|kubectl|docker|podman|terraform|helm|aws|gcloud|git|psql|mysql|redis-cli|curl|npm|pip|systemctl|journalctl|htop|commands?|pods?|containers? (?:list|status)|metrics?|latency|latencies|p(?:50|90|95|99|999)|cpu|memory|throughput|error[- ]rates?|request rates?|qps|rps|spikes?|graphs?|charts?|plots?|alerts?|readings?|results?|numbers|timestamps?)\b|\b\d+(?:\.\d+)? ?(?:ms|s|%|mb|gb)(?!\w)/i;

/** How far apart (characters) a surface and its output may sit and still describe one picture. */
const NEAR = 60;

/** Phrases that say the image is not real output (an icon of a terminal, an abstract dashboard motif). */
const ABSTRACT = /\b(icon|abstract|symbol(ic)?|stylized|stylised|motif|metaphor)\b/i;

export const GENUINE_EVIDENCE_HINT =
  "Screenshots, terminal and console output, dashboards and metric charts must come from a real run: record the command in the Lab (the editor's Record now) or use a terminal capture, not an image model.";

/** The prompts the site writes itself from an article (simple.ts): its own section text is not the person's ask. */
const SITE_TEMPLATE = /^(Editorial cover illustration for|Illustration for a section of) a technology article titled /;
export const isSiteTemplatePrompt = (prompt: string) => SITE_TEMPLATE.test(prompt.trim());

/** The first place a surface (terminal, monitor, dashboard) sits next to real output, as the text that shows it. */
function surfaceWithOutput(p: string): string | null {
  const surfaces = new RegExp(SURFACE.source, "gi");
  for (let m = surfaces.exec(p); m; m = surfaces.exec(p)) {
    const from = Math.max(0, m.index - NEAR);
    const to = Math.min(p.length, m.index + m[0].length + NEAR);
    const out = OUTPUT.exec(p.slice(from, to));
    if (out) return `${m[0]} … ${out[0]}`;
  }
  return null;
}

/**
 * The reason a request is refused, or null. A prompt that depicts real tool output (a screenshot, a terminal or
 * monitor showing commands, logs or metrics) is refused whatever style it asks for: "stylized" or "abstract" does
 * not make invented output genuine. Only an idea with no output in it ("a stylized terminal icon", "an abstract
 * dashboard motif") is allowed. Genuine evidence never passes through here: it comes from the Lab's captures.
 */
export function fakeEvidenceRequest(prompt: string | null | undefined): string | null {
  const p = (prompt ?? "").replace(/\s+/g, " ").trim();
  if (!p) return null;
  const direct = DEPICT.exec(p)?.[0] ?? null;
  const shown = direct ?? surfaceWithOutput(p);
  if (!shown) return null;
  // An icon or motif with no output in it is an idea, not evidence. Any output named in the prompt cancels that.
  if (ABSTRACT.test(p) && !OUTPUT.test(p) && !/screen ?shots?|screen ?captures?/i.test(p)) return null;
  return `An image model cannot make "${shown}": it would invent the output. ${GENUINE_EVIDENCE_HINT}`;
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
