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
 * - KAN-179 (D-381): verification artefacts (a CI or coverage badge, a test count, "build passing", a benchmark or uptime
 *   figure, a verification report) are refused whatever surface or style a prompt names: a model would invent the
 *   result. `fakeEvidence` says which rule refused (the refusal counter's label). `fakeEvidenceInArticleWords` checks
 *   the article's own words inside a prompt the site built (simple.ts siteTemplateWords) with the narrower rules that
 *   fit an article's text. The Visual crew runs the same rules (seo-agent/app/fake_evidence.py); the shared cases are
 *   tests/fixtures/fake-evidence.json.
 */

/** What a request asks a model to draw: a screenshot, terminal, console, log, dashboard or metric chart. */
const DEPICT =
  /\b(screen ?shots?|screen ?captures?|screen ?grabs?|screen ?caps?|print ?screens?|snapshots? of (?:the |a |an )?(?:terminal|console|shell|dashboard|screen|monitor)|terminal (window|screen|session|output)s?|console (window|screen|output|log)s?|command[- ]line output|cli output|shell output|(kubectl|docker|terraform|helm|aws|git)\b[\w\s-]{0,30}?\boutput|(output|logs?) (in|on) an? (terminal|console)|log (output|lines?|files?)|stack ?traces?|(grafana|kibana|datadog|prometheus|cloudwatch|monitoring|metrics?|observability) (dashboard|panel|graph|chart|screen)s?|dashboards? (showing|with|of) (metrics|cpu|memory|latency|errors|traffic|requests)|(cpu|memory|latency|error[- ]rate|throughput|traffic) (graph|chart|plot)s?|benchmark (results?|chart|graph)s?)\b/i;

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

/**
 * The same words in other languages a person may write a prompt in (Spanish, Portuguese, French, German, Italian,
 * Polish, Russian, Hindi, Chinese, Japanese, Korean). Latin accents are removed first (`fold`), so "écran" is "ecran".
 * Scripts that put spaces between words are matched as whole words; Chinese, Japanese and Korean as substrings.
 * Languages not listed here are not covered: the English rules still apply to any English words in the prompt.
 */
const words = (alts: string[]) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${alts.join("|")})(?![\\p{L}\\p{N}])`, "iu");
const chars = (alts: string[]) => new RegExp(`(?:${alts.join("|")})`, "u");
const SHOT_INTL = [
  words(["captura de pantalla", "captura de tela", "capture d'ecran", "capture d’ecran", "bildschirmfoto", "bildschirmaufnahme", "schermata", "zrzut ekranu", "снимок экрана", "скриншот\\p{L}*", "स्क्रीनशॉट"]),
  chars(["截图", "截屏", "屏幕截图", "螢幕截圖", "截圖", "スクリーンショット", "スクショ", "画面キャプチャ", "스크린샷", "화면 캡처"]),
];
const SURFACE_INTL = [
  words(["consola", "konsole", "terminale", "pantalla", "ecran", "bildschirm", "tela", "schermo", "tablero", "panel de control", "tableau de bord", "painel", "cruscotto", "терминал\\p{L}*", "консол\\p{L}*", "экран\\p{L}*", "монитор\\p{L}*", "дашборд\\p{L}*", "панел\\p{L}* мониторинга", "टर्मिनल", "कंसोल", "स्क्रीन", "डैशबोर्ड", "मॉनिटर"]),
  chars(["终端", "終端", "控制台", "命令行", "屏幕", "螢幕", "显示器", "仪表板", "仪表盘", "儀表板", "ターミナル", "コンソール", "画面", "ダッシュボード", "モニター", "터미널", "콘솔", "화면", "대시보드", "모니터"]),
];
const OUTPUT_INTL = [
  words(["salida", "sortie", "ausgabe", "saida", "uscita", "registros?", "journaux", "protokoll\\p{L}*", "fehler\\p{L}*", "errore?s", "erreurs?", "erros?", "errori", "latencia", "latence", "latenz", "latenza", "metricas", "metriques", "metriken", "metriche", "graficos?", "graphiques?", "comandos?", "commandes?", "befehl\\p{L}*", "comandi", "вывод\\p{L}*", "лог\\p{L}*", "журнал\\p{L}*", "ошибк\\p{L}*", "задержк\\p{L}*", "метрик\\p{L}*", "график\\p{L}*", "команд\\p{L}*", "आउटपुट", "लॉग", "त्रुटि", "मेट्रिक्स", "विलंबता", "कमांड"]),
  chars(["输出", "輸出", "日志", "日誌", "错误", "錯誤", "报错", "延迟", "延遲", "指标", "指標", "命令", "出力", "ログ", "エラー", "レイテンシ", "メトリクス", "コマンド", "출력", "로그", "오류", "에러", "지연", "명령"]),
];
const anyOf = (res: RegExp[], text: string) => res.some((r) => r.test(text));

/** Latin accents removed (écran → ecran), other scripts untouched, lower case. */
const fold = (text: string) => text.normalize("NFD").replace(/(\p{Script=Latin})\p{M}+/gu, "$1").normalize("NFC").toLowerCase();

/** A command line written out ("kubectl get pods", "docker ps", "htop"): asking a model to draw it invents its output. */
const COMMAND =
  /(?<![\w-])(?:(?:kubectl|docker|podman|terraform|helm|git|psql|mysql|redis-cli|curl|npm|pip|systemctl|journalctl|aws|gcloud|az|k9s)\s+(?:get|describe|logs?|apply|delete|ps|run|exec|images|plan|init|install|upgrade|list|ls|status|diff|show|top|rollout|events|-{1,2}[a-z][\w-]*)|htop|nvidia-smi|neofetch)(?![\w-])/i;

/** Words that ask for a capture of a screen, whatever it shows (an article's words name a screenshot only to ask for one). */
const SHOT = /\b(?:screen ?shots?|screen ?captures?|screen ?grabs?|screen ?caps?|print ?screens?)\b/i;

/** A chart, graph or plot of a measured value: the model would invent the numbers. */
const CHART = /\b(?:graphs?|charts?|plots?|heat ?maps?|histograms?|sparklines?)\b|(?<![\p{L}\p{N}])(?:graficos?|graphiques?|grafik\p{L}*|график\p{L}*)(?![\p{L}\p{N}])|图表|圖表|グラフ|그래프/iu;
const MEASURE =
  /\b(?:latenc(?:y|ies)|cpu|memory|throughput|error[- ]rates?|requests? (?:per|a) (?:second|minute)|response times?|qps|rps|uptime|p(?:50|90|95|99|999)|load average|disk usage|traffic)\b|(?<![\p{L}\p{N}])(?:latencia|latence|latenz|latenza|задержк\p{L}*|विलंबता)(?![\p{L}\p{N}])|延迟|延遲|レイテンシ|지연/iu;

/** How far apart (characters) a surface and its output may sit and still describe one picture. */
const NEAR = 60;

/** Phrases that say the image is not real output (an icon of a terminal, an abstract dashboard motif). */
const ABSTRACT = /\b(icon|abstract|symbol(ic)?|stylized|stylised|motif|metaphor)\b/i;

export const GENUINE_EVIDENCE_HINT =
  "Screenshots, terminal and console output, dashboards, metric charts, CI and coverage badges, test counts and benchmark figures must come from a real run: record the command in the Lab (the editor's Record now), use a terminal capture, or link the CI run, not an image model.";

/**
 * The shape of the prompts the site writes itself from an article (simple.ts). Only a description: anyone can type
 * these words, so it never exempts a prompt from the check (the caller says so with `sitePrompt`, jobs.ts).
 */
const SITE_TEMPLATE = /^(Editorial cover illustration for|Illustration for a section of) a technology article titled /;
export const isSiteTemplatePrompt = (prompt: string) => SITE_TEMPLATE.test(prompt.trim());

/** Every place a surface (terminal, monitor, dashboard) is named, in English or another listed language. */
function surfaces(p: string): { at: number; text: string }[] {
  const found: { at: number; text: string }[] = [];
  for (const re of [SURFACE, ...SURFACE_INTL]) {
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
    for (let m = g.exec(p); m; m = g.exec(p)) {
      found.push({ at: m.index, text: m[0] });
      if (m[0].length === 0) g.lastIndex++;
    }
  }
  return found;
}

const outputIn = (text: string) => OUTPUT.exec(text)?.[0] ?? OUTPUT_INTL.map((r) => r.exec(text)?.[0]).find(Boolean) ?? null;

/** The first place a surface sits next to real output, as the text that shows it. */
function surfaceWithOutput(p: string): string | null {
  for (const s of surfaces(p)) {
    const out = outputIn(p.slice(Math.max(0, s.at - NEAR), Math.min(p.length, s.at + s.text.length + NEAR)));
    if (out) return `${s.text} … ${out}`;
  }
  return null;
}

/** A chart, graph or plot of a measured value (latency, CPU, error rate) close enough to describe one picture. */
function chartOfMeasure(p: string): string | null {
  const g = new RegExp(CHART.source, `${CHART.flags}g`);
  for (let m = g.exec(p); m; m = g.exec(p)) {
    const near = MEASURE.exec(p.slice(Math.max(0, m.index - NEAR), Math.min(p.length, m.index + m[0].length + NEAR)));
    if (near) return `${m[0]} … ${near[0]}`;
  }
  return null;
}

/**
 * KAN-179: verification artefacts. Each rule is a thing plus the context that makes it a result: a badge or shield next
 * to CI, test, coverage or status words; a count of tests that passed or failed; a coverage figure; a build, pipeline or
 * checks state on a page; a benchmark with a number; a measured value (uptime, latency, error rate) with its unit on a
 * page or panel; a verification report. A badge with no such context ("a police badge"), a shield as a metaphor, a
 * flow diagram of a pipeline or "a passing build" as an idea stays allowed.
 */
const NUM = String.raw`\d+(?:[.,]\d+)?`;
const BADGE = /(?<![\p{L}\p{N}])(?:badges?|shields?(?:\.io)?|status (?:pills?|icons?|chips?|lights?|indicators?)|insignias?|abzeichen|distintivos?|selos?|значк\p{L}*)(?![\p{L}\p{N}])|徽章|バッジ|배지/u;
const BADGE_CONTEXT = /(?<![\p{L}\p{N}])(?:ci|cd|builds?|pipelines?|workflows?|tests?|testes|pruebas|coverage|cobertura|couverture|abdeckung|copertura|passing|passed|failing|failed|bestanden|green|red|status|checks?|quality gate|releases?|versions?|deploy(?:ed|ments?)?|uptime)(?![\p{L}\p{N}])|\d+(?:[.,]\d+)? ?%/u;
const TESTS = String.raw`(?:unit |integration |e2e |end-to-end |smoke )?(?:tests?|specs?|test cases?|checks?|assertions?|testes|pruebas|тест\p{L}*)`;
const PASSED = String.raw`(?:passed|passing|pass|passes|failed|failing|fail|fails|green|succeeded|ok|bestanden|reussis|pasaron|aprobad[oa]s|passaram|superati|пройден\p{L}*)`;
const TEST_COUNT = [
  new RegExp(String.raw`(?<![\p{L}\p{N}])${NUM} ?(?:/|of|out of|von|de|sur|di|из) ?${NUM} ${TESTS}`, "u"),
  new RegExp(String.raw`(?<![\p{L}\p{N}])(?:all )?${NUM} ${TESTS} (?:have |are |were )?${PASSED}(?![\p{L}\p{N}])`, "u"),
  new RegExp(String.raw`(?<![\p{L}\p{N}])${NUM} (?:passed|failed|passing|failing|skipped)(?![\p{L}\p{N}])`, "u"),
  new RegExp(String.raw`${NUM} ?% (?:of (?:the |all )?(?:${NUM} )?)?${TESTS}`, "u"),
  new RegExp(String.raw`(?<![\p{L}\p{N}])${TESTS} ${PASSED}:? ?${NUM}`, "u"),
];
const COVERAGE_WORD = String.raw`(?:coverage|cobertura|couverture|abdeckung|copertura|покрыти\p{L}*)`;
const COVERAGE = [new RegExp(String.raw`(?<![\p{L}\p{N}])${COVERAGE_WORD}(?![\p{L}\p{N}])[^.;]{0,25}?${NUM} ?%`, "u"), new RegExp(String.raw`${NUM} ?% (?:[\p{L}-]+ ){0,2}${COVERAGE_WORD}(?![\p{L}\p{N}])`, "u")];
const STATUS = /\b(?:builds?|pipelines?|workflows?|ci|checks?|deploy(?:ment)?s?|jobs?|runs?|tests?)\b (?:is |are |was |were |has |have )?(?:all )?(?:passing|passed|failing|failed|green|red|succeeded|successful|broken)\b/;
const SHOWN = /\b(?:show|shows|showing|shown|display|displays|displaying|reads?|reading|says?|saying|page|ui|panel|screen|tab|github actions|gitlab|jenkins|circleci|buildkite|travis|argo ?cd|dashboard|status)\b/;
const BENCHMARK = /\b(?:benchmarks?|load tests?|perf(?:ormance)? tests?|lighthouse(?: scores?)?|speed ?tests?|stress tests?)\b/;
const METRIC = /\b(?:uptime|availability|latenc(?:y|ies)|error[- ]rates?|p(?:50|90|95|99|999)|throughput|response times?|apdex|requests? per second|rps|qps|cpu (?:usage|utili[sz]ation|load)|memory (?:usage|utili[sz]ation)|load average)\b/;
const VALUE = /\b\d+(?:[.,]\d+)? ?(?:%|ms|s|rps|qps|req\/s|gb|mb)(?!\w)/;
const METRIC_SHOWN = /\b(?:status page|page|panel|screen|shows?|showing|displays?|displaying|reads?|reading|reports?|readout|dashboard|widget|tile)\b/;
const VERIFICATION = /\b(?:verification|validation|lab) (?:results?|reports?|passed|succeeded|summary)\b|\b(?:every|all) (?:[\w-]+ ){0,2}(?:verified|validated)\b/;

export type EvidenceRule = "screenshot" | "command" | "surface_output" | "chart" | "artefact_badge" | "artefact_tests" | "artefact_coverage" | "artefact_status" | "artefact_benchmark" | "artefact_metric" | "artefact_verification";
/** Every rule, for the refusal counter's fixed label set. */
export const EVIDENCE_RULES: readonly EvidenceRule[] = ["screenshot", "command", "surface_output", "chart", "artefact_badge", "artefact_tests", "artefact_coverage", "artefact_status", "artefact_benchmark", "artefact_metric", "artefact_verification"];
export type EvidenceRefusal = { rule: EvidenceRule; shown: string; reason: string };

/** `a` and a match of `b` within NEAR characters of it, as the text that shows them, or null. */
function near(p: string, a: RegExp, b: RegExp): string | null {
  const g = new RegExp(a.source, a.flags.includes("g") ? a.flags : `${a.flags}g`);
  for (let m = g.exec(p); m; m = g.exec(p)) {
    const other = b.exec(p.slice(Math.max(0, m.index - NEAR), Math.min(p.length, m.index + m[0].length + NEAR)));
    if (other) return other[0] === m[0] ? m[0] : `${m[0]} … ${other[0]}`;
    if (m[0].length === 0) g.lastIndex++;
  }
  return null;
}

/** The verification artefact a folded prompt asks for, or null. Never cancelled by a style word. */
function artefact(p: string): { rule: EvidenceRule; shown: string } | null {
  const badge = near(p, BADGE, BADGE_CONTEXT);
  if (badge) return { rule: "artefact_badge", shown: badge };
  const count = TEST_COUNT.map((r) => r.exec(p)?.[0]).find(Boolean);
  if (count) return { rule: "artefact_tests", shown: count };
  const coverage = COVERAGE.map((r) => r.exec(p)?.[0]).find(Boolean);
  if (coverage) return { rule: "artefact_coverage", shown: coverage };
  const status = near(p, STATUS, SHOWN);
  if (status) return { rule: "artefact_status", shown: status };
  const bench = near(p, BENCHMARK, /\d/);
  if (bench) return { rule: "artefact_benchmark", shown: bench };
  const metric = near(p, METRIC, VALUE);
  if (metric && METRIC_SHOWN.test(p)) return { rule: "artefact_metric", shown: metric };
  const verified = VERIFICATION.exec(p)?.[0];
  if (verified) return { rule: "artefact_verification", shown: verified };
  return null;
}

const refusal = (rule: EvidenceRule, shown: string): EvidenceRefusal => ({
  rule,
  shown,
  reason: `An image model cannot make "${shown.slice(0, 120)}": it would invent the ${rule.startsWith("artefact_") ? "result" : "output"}. ${GENUINE_EVIDENCE_HINT}`,
});

const normalise = (prompt: string | null | undefined) => fold((prompt ?? "").replace(/\s+/g, " ").trim());

/**
 * Why a request is refused, with the rule that refused it, or null. A prompt that depicts real tool output (a
 * screenshot; a terminal, prompt or monitor showing commands, logs or metrics; a command line written out; a chart of
 * measured values) or a verification artefact (KAN-179) is refused whatever style it asks for and in any of the listed
 * languages: "stylized" or "abstract" does not make invented output genuine. Only an idea with no output in it ("a
 * stylized terminal icon", "an abstract dashboard motif") is allowed. Genuine evidence never passes through here: it
 * comes from the Lab's captures. The site's own article-image prompts are checked by `fakeEvidenceInArticleWords` on
 * their article words (jobs.ts `sitePrompt`), never exempted by how a prompt begins.
 */
export function fakeEvidence(prompt: string | null | undefined): EvidenceRefusal | null {
  const p = normalise(prompt);
  if (!p) return null;
  const art = artefact(p);
  if (art) return refusal(art.rule, art.shown);
  const shot = DEPICT.exec(p)?.[0] ?? SHOT_INTL.map((r) => r.exec(p)?.[0]).find(Boolean) ?? null;
  const command = shot ? null : (COMMAND.exec(p)?.[0] ?? null);
  const surface = shot || command ? null : surfaceWithOutput(p);
  const chart = shot || command || surface ? null : chartOfMeasure(p);
  const shown = shot ?? command ?? surface ?? chart;
  if (!shown) return null;
  // An icon or motif with no output in it is an idea, not evidence. Any output, command or screenshot cancels that.
  if (ABSTRACT.test(p) && !outputIn(p) && !COMMAND.test(p) && !/screen ?shots?|screen ?captures?|screen ?grabs?/i.test(p) && !anyOf(SHOT_INTL, p) && !chartOfMeasure(p)) return null;
  return refusal(shot ? "screenshot" : command ? "command" : surface ? "surface_output" : "chart", shown);
}

/** The reason a request is refused, or null (`fakeEvidence` without the rule). */
export function fakeEvidenceRequest(prompt: string | null | undefined): string | null {
  return fakeEvidence(prompt)?.reason ?? null;
}

/**
 * The article's own words inside a prompt the site built (its title, summary, topics or section text: simple.ts
 * siteTemplateWords), checked with the rules that fit an article's text (KAN-179). An article about kubectl or Grafana
 * may name commands, logs and dashboards, and the template forbids drawing them, so those rules do not apply here. A
 * verification artefact (a badge, a test count, a coverage or uptime figure) or a screenshot of output does: the image
 * model would draw it whatever the template's "No …" clause says.
 */
export function fakeEvidenceInArticleWords(words: string | null | undefined): EvidenceRefusal | null {
  const p = normalise(words);
  if (!p) return null;
  const art = artefact(p);
  if (art) return refusal(art.rule, art.shown);
  const shot = near(p, SHOT, OUTPUT) ?? SHOT_INTL.map((r) => near(p, r, OUTPUT) ?? OUTPUT_INTL.map((o) => near(p, r, o)).find(Boolean)).find(Boolean) ?? null;
  return shot ? refusal("screenshot", shot) : null;
}

/** Added to the site's own article-image prompt (simple.ts inlinePrompt). */
export const NO_FAKE_EVIDENCE = "screenshots, terminals, logs, dashboards, charts, badges or test results";

const CLAIMS_REAL = /\b(screen ?shot|screen ?capture|terminal output|console output|command output|captured output|dashboard|grafana|real output|actual output)\b/i;

/** An AI-generated image presented as a screenshot or real output (its alt text or title says so). */
export function evidenceImageIssue(m: { alt?: string | null; title?: string | null; aiGenerated: boolean; labCapture?: boolean }): string | null {
  if (!m.aiGenerated || m.labCapture) return null;
  const text = `${m.alt ?? ""} ${m.title ?? ""}`;
  return CLAIMS_REAL.test(text) ? "An AI-generated image is described as a screenshot or real output: replace it with a Lab capture or describe it as an illustration." : null;
}
