"""No fabricated evidence in generated images (KAN-179, D-381): the Visual crew's copy of the web app's check.

The web app refuses a person's request when it is recorded (src/lib/media-gen/evidence.ts `fakeEvidence`, jobs.ts). The
crew writes its own prompt afterwards, from the brief and the article, and that prompt reaches the image model through
LiteLLM, so it is checked here too, right before the image call (app/flows/media.py), with the same rules:

- `fake_evidence`: a prompt that asks a model to draw real tool output (a screenshot; a terminal, prompt or monitor
  showing commands, logs or metrics; a command line written out; a chart of measured values) or a verification artefact
  (a CI or coverage badge, a test count, a build or checks state on a page, a benchmark or uptime figure, a verification
  report). A style word ("stylized", "abstract") never lets one through; an idea with no output in it does.
- `fake_evidence_in_article_words`: the narrower rules for the article's own words inside a prompt the site built
  (`site_template_words`): an article about kubectl may name commands and dashboards, but not ask for a badge, a test
  count or a screenshot of output.

The cases both copies must agree on are in tests/fixtures/fake-evidence.json (tests/test_fake_evidence.py runs them
here, tests/content-aware-visuals.test.ts in the web app). Pure: no I/O, regular expressions only. Python's `re` has no
\\p{L}: `[^\\W\\d_]` (a letter) and `[^\\W_]` (a letter or digit) stand in for \\p{L} and [\\p{L}\\p{N}].
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass

L = r"[^\W\d_]"  # one letter, any script
_NB = r"(?<![^\W_])"  # not after a letter or digit
_NA = r"(?![^\W_])"  # not before a letter or digit


def _words(alts: list[str]) -> re.Pattern[str]:
    return re.compile(f"{_NB}(?:{'|'.join(alts)}){_NA}", re.I)


def _chars(alts: list[str]) -> re.Pattern[str]:
    return re.compile(f"(?:{'|'.join(alts)})")


DEPICT = re.compile(
    r"\b(screen ?shots?|screen ?captures?|screen ?grabs?|screen ?caps?|print ?screens?|snapshots? of (?:the |a |an )?(?:terminal|console|shell|dashboard|screen|monitor)|terminal (window|screen|session|output)s?|console (window|screen|output|log)s?|command[- ]line output|cli output|shell output|(kubectl|docker|terraform|helm|aws|git)\b[\w\s-]{0,30}?\boutput|(output|logs?) (in|on) an? (terminal|console)|log (output|lines?|files?)|stack ?traces?|(grafana|kibana|datadog|prometheus|cloudwatch|monitoring|metrics?|observability) (dashboard|panel|graph|chart|screen)s?|dashboards? (showing|with|of) (metrics|cpu|memory|latency|errors|traffic|requests)|(cpu|memory|latency|error[- ]rate|throughput|traffic) (graph|chart|plot)s?|benchmark (results?|chart|graph)s?)\b",
    re.I,
)
SURFACE = re.compile(
    r"\b(terminals?|consoles?|shells?|bash|zsh|powershell|cmd|command[- ]?lines?|cli|(?:bash|shell|zsh|terminal|command|cmd) prompts?|ide|code editors?|editor windows?|browser windows?|monitors?|screens?|displays?|laptops?|dashboards?|grafana|kibana|datadog|prometheus|cloudwatch)\b",
    re.I,
)
OUTPUT = re.compile(
    r"\b(?:outputs?|logs?|log lines|errors?|error messages|exceptions?|stack ?traces?|tracebacks?|kubectl|docker|podman|terraform|helm|aws|gcloud|git|psql|mysql|redis-cli|curl|npm|pip|systemctl|journalctl|htop|commands?|pods?|containers? (?:list|status)|metrics?|latency|latencies|p(?:50|90|95|99|999)|cpu|memory|throughput|error[- ]rates?|request rates?|qps|rps|spikes?|graphs?|charts?|plots?|alerts?|readings?|results?|numbers|timestamps?)\b|\b\d+(?:\.\d+)? ?(?:ms|s|%|mb|gb)(?!\w)",
    re.I,
)
SHOT_INTL = [
    _words(["captura de pantalla", "captura de tela", "capture d'ecran", "capture d’ecran", "bildschirmfoto", "bildschirmaufnahme", "schermata", "zrzut ekranu", "снимок экрана", f"скриншот{L}*", "स्क्रीनशॉट"]),
    _chars(["截图", "截屏", "屏幕截图", "螢幕截圖", "截圖", "スクリーンショット", "スクショ", "画面キャプチャ", "스크린샷", "화면 캡처"]),
]
SURFACE_INTL = [
    _words(["consola", "konsole", "terminale", "pantalla", "ecran", "bildschirm", "tela", "schermo", "tablero", "panel de control", "tableau de bord", "painel", "cruscotto", f"терминал{L}*", f"консол{L}*", f"экран{L}*", f"монитор{L}*", f"дашборд{L}*", f"панел{L}* мониторинга", "टर्मिनल", "कंसोल", "स्क्रीन", "डैशबोर्ड", "मॉनिटर"]),
    _chars(["终端", "終端", "控制台", "命令行", "屏幕", "螢幕", "显示器", "仪表板", "仪表盘", "儀表板", "ターミナル", "コンソール", "画面", "ダッシュボード", "モニター", "터미널", "콘솔", "화면", "대시보드", "모니터"]),
]
OUTPUT_INTL = [
    _words(["salida", "sortie", "ausgabe", "saida", "uscita", "registros?", "journaux", f"protokoll{L}*", f"fehler{L}*", "errore?s", "erreurs?", "erros?", "errori", "latencia", "latence", "latenz", "latenza", "metricas", "metriques", "metriken", "metriche", "graficos?", "graphiques?", "comandos?", "commandes?", f"befehl{L}*", "comandi", f"вывод{L}*", f"лог{L}*", f"журнал{L}*", f"ошибк{L}*", f"задержк{L}*", f"метрик{L}*", f"график{L}*", f"команд{L}*", "आउटपुट", "लॉग", "त्रुटि", "मेट्रिक्स", "विलंबता", "कमांड"]),
    _chars(["输出", "輸出", "日志", "日誌", "错误", "錯誤", "报错", "延迟", "延遲", "指标", "指標", "命令", "出力", "ログ", "エラー", "レイテンシ", "メトリクス", "コマンド", "출력", "로그", "오류", "에러", "지연", "명령"]),
]
COMMAND = re.compile(
    r"(?<![\w-])(?:(?:kubectl|docker|podman|terraform|helm|git|psql|mysql|redis-cli|curl|npm|pip|systemctl|journalctl|aws|gcloud|az|k9s)\s+(?:get|describe|logs?|apply|delete|ps|run|exec|images|plan|init|install|upgrade|list|ls|status|diff|show|top|rollout|events|-{1,2}[a-z][\w-]*)|htop|nvidia-smi|neofetch)(?![\w-])",
    re.I,
)
CHART = re.compile(rf"\b(?:graphs?|charts?|plots?|heat ?maps?|histograms?|sparklines?)\b|{_NB}(?:graficos?|graphiques?|grafik{L}*|график{L}*){_NA}|图表|圖表|グラフ|그래프", re.I)
MEASURE = re.compile(
    rf"\b(?:latenc(?:y|ies)|cpu|memory|throughput|error[- ]rates?|requests? (?:per|a) (?:second|minute)|response times?|qps|rps|uptime|p(?:50|90|95|99|999)|load average|disk usage|traffic)\b|{_NB}(?:latencia|latence|latenz|latenza|задержк{L}*|विलंबता){_NA}|延迟|延遲|レイテンシ|지연",
    re.I,
)
SHOT = re.compile(r"\b(?:screen ?shots?|screen ?captures?|screen ?grabs?|screen ?caps?|print ?screens?)\b", re.I)
ABSTRACT = re.compile(r"\b(icon|abstract|symbol(ic)?|stylized|stylised|motif|metaphor)\b", re.I)
NEAR = 60

# Verification artefacts (KAN-179): src/lib/media-gen/evidence.ts has the same rules and says why each is there.
NUM = r"\d+(?:[.,]\d+)?"
BADGE = re.compile(rf"{_NB}(?:badges?|shields?(?:\.io)?|status (?:pills?|icons?|chips?|lights?|indicators?)|insignias?|abzeichen|distintivos?|selos?|значк{L}*){_NA}|徽章|バッジ|배지")
BADGE_CONTEXT = re.compile(rf"{_NB}(?:ci|cd|builds?|pipelines?|workflows?|tests?|testes|pruebas|coverage|cobertura|couverture|abdeckung|copertura|passing|passed|failing|failed|bestanden|green|red|status|checks?|quality gate|releases?|versions?|deploy(?:ed|ments?)?|uptime){_NA}|\d+(?:[.,]\d+)? ?%")
TESTS = rf"(?:unit |integration |e2e |end-to-end |smoke )?(?:tests?|specs?|test cases?|checks?|assertions?|testes|pruebas|тест{L}*)"
PASSED = rf"(?:passed|passing|pass|passes|failed|failing|fail|fails|green|succeeded|ok|bestanden|reussis|pasaron|aprobad[oa]s|passaram|superati|пройден{L}*)"
TEST_COUNT = [
    re.compile(rf"{_NB}{NUM} ?(?:/|of|out of|von|de|sur|di|из) ?{NUM} {TESTS}"),
    re.compile(rf"{_NB}(?:all )?{NUM} {TESTS} (?:have |are |were )?{PASSED}{_NA}"),
    re.compile(rf"{_NB}{NUM} (?:passed|failed|passing|failing|skipped){_NA}"),
    re.compile(rf"{NUM} ?% (?:of (?:the |all )?(?:{NUM} )?)?{TESTS}"),
    re.compile(rf"{_NB}{TESTS} {PASSED}:? ?{NUM}"),
]
COVERAGE_WORD = rf"(?:coverage|cobertura|couverture|abdeckung|copertura|покрыти{L}*)"
COVERAGE = [re.compile(rf"{_NB}{COVERAGE_WORD}{_NA}[^.;]{{0,25}}?{NUM} ?%"), re.compile(rf"{NUM} ?% (?:[^\W\d_-]+(?:-[^\W\d_]+)* ){{0,2}}{COVERAGE_WORD}{_NA}")]
STATUS = re.compile(r"\b(?:builds?|pipelines?|workflows?|ci|checks?|deploy(?:ment)?s?|jobs?|runs?|tests?)\b (?:is |are |was |were |has |have )?(?:all )?(?:passing|passed|failing|failed|green|red|succeeded|successful|broken)\b")
SHOWN = re.compile(r"\b(?:show|shows|showing|shown|display|displays|displaying|reads?|reading|says?|saying|page|ui|panel|screen|tab|github actions|gitlab|jenkins|circleci|buildkite|travis|argo ?cd|dashboard|status)\b")
BENCHMARK = re.compile(r"\b(?:benchmarks?|load tests?|perf(?:ormance)? tests?|lighthouse(?: scores?)?|speed ?tests?|stress tests?)\b")
METRIC = re.compile(r"\b(?:uptime|availability|latenc(?:y|ies)|error[- ]rates?|p(?:50|90|95|99|999)|throughput|response times?|apdex|requests? per second|rps|qps|cpu (?:usage|utili[sz]ation|load)|memory (?:usage|utili[sz]ation)|load average)\b")
VALUE = re.compile(r"\b\d+(?:[.,]\d+)? ?(?:%|ms|s|rps|qps|req/s|gb|mb)(?!\w)")
METRIC_SHOWN = re.compile(r"\b(?:status page|page|panel|screen|shows?|showing|displays?|displaying|reads?|reading|reports?|readout|dashboard|widget|tile)\b")
VERIFICATION = re.compile(r"\b(?:verification|validation|lab) (?:results?|reports?|passed|succeeded|summary)\b|\b(?:every|all) (?:[\w-]+ ){0,2}(?:verified|validated)\b")

GENUINE_EVIDENCE_HINT = (
    "Screenshots, terminal and console output, dashboards, metric charts, CI and coverage badges, test counts and benchmark "
    "figures must come from a real run: record the command in the Lab (the editor's Record now), use a terminal capture, "
    "or link the CI run, not an image model."
)
RULES = ("screenshot", "command", "surface_output", "chart", "artefact_badge", "artefact_tests", "artefact_coverage", "artefact_status", "artefact_benchmark", "artefact_metric", "artefact_verification")


@dataclass(frozen=True)
class Refusal:
    rule: str
    shown: str
    reason: str


def fold(text: str) -> str:
    """Latin accents removed (écran → ecran), other scripts untouched, lower case: the web app's `fold`."""
    out: list[str] = []
    latin = False
    for ch in unicodedata.normalize("NFD", text):
        if unicodedata.category(ch).startswith("M"):
            if not latin:
                out.append(ch)
            continue
        latin = "LATIN" in unicodedata.name(ch, "")
        out.append(ch)
    return unicodedata.normalize("NFC", "".join(out)).lower()


def _normalise(prompt: str | None) -> str:
    return fold(" ".join((prompt or "").split()))


def _first(patterns: list[re.Pattern[str]], text: str) -> str | None:
    for r in patterns:
        m = r.search(text)
        if m:
            return m.group(0)
    return None


def _near(p: str, a: re.Pattern[str], b: re.Pattern[str]) -> str | None:
    for m in a.finditer(p):
        other = b.search(p[max(0, m.start() - NEAR) : min(len(p), m.end() + NEAR)])
        if other:
            return m.group(0) if other.group(0) == m.group(0) else f"{m.group(0)} … {other.group(0)}"
    return None


def _output_in(text: str) -> str | None:
    m = OUTPUT.search(text)
    return m.group(0) if m else _first(OUTPUT_INTL, text)


def _surface_with_output(p: str) -> str | None:
    for re_ in [SURFACE, *SURFACE_INTL]:
        for m in re_.finditer(p):
            out = _output_in(p[max(0, m.start() - NEAR) : min(len(p), m.end() + NEAR)])
            if out:
                return f"{m.group(0)} … {out}"
    return None


def _chart_of_measure(p: str) -> str | None:
    return _near(p, CHART, MEASURE)


def _artefact(p: str) -> tuple[str, str] | None:
    if badge := _near(p, BADGE, BADGE_CONTEXT):
        return "artefact_badge", badge
    if count := _first(TEST_COUNT, p):
        return "artefact_tests", count
    if coverage := _first(COVERAGE, p):
        return "artefact_coverage", coverage
    if status := _near(p, STATUS, SHOWN):
        return "artefact_status", status
    if bench := _near(p, BENCHMARK, re.compile(r"\d")):
        return "artefact_benchmark", bench
    metric = _near(p, METRIC, VALUE)
    if metric and METRIC_SHOWN.search(p):
        return "artefact_metric", metric
    if m := VERIFICATION.search(p):
        return "artefact_verification", m.group(0)
    return None


def _refusal(rule: str, shown: str) -> Refusal:
    what = "result" if rule.startswith("artefact_") else "output"
    return Refusal(rule, shown, f'An image model cannot make "{shown[:120]}": it would invent the {what}. {GENUINE_EVIDENCE_HINT}')


def fake_evidence(prompt: str | None) -> Refusal | None:
    """Why a prompt is refused (with the rule that refused it), or None. The web app's `fakeEvidence`."""
    p = _normalise(prompt)
    if not p:
        return None
    if art := _artefact(p):
        return _refusal(*art)
    shot_m = DEPICT.search(p)
    shot = shot_m.group(0) if shot_m else _first(SHOT_INTL, p)
    cmd_m = None if shot else COMMAND.search(p)
    command = cmd_m.group(0) if cmd_m else None
    surface = None if shot or command else _surface_with_output(p)
    chart = None if shot or command or surface else _chart_of_measure(p)
    shown = shot or command or surface or chart
    if not shown:
        return None
    if ABSTRACT.search(p) and not _output_in(p) and not COMMAND.search(p) and not re.search(r"screen ?shots?|screen ?captures?|screen ?grabs?", p, re.I) and not _first(SHOT_INTL, p) and not _chart_of_measure(p):
        return None
    return _refusal("screenshot" if shot else "command" if command else "surface_output" if surface else "chart", shown)


def fake_evidence_in_article_words(words: str | None) -> Refusal | None:
    """The article's own words inside a site-built prompt, with the rules that fit an article. The web app's
    `fakeEvidenceInArticleWords`."""
    p = _normalise(words)
    if not p:
        return None
    if art := _artefact(p):
        return _refusal(*art)
    shot = _near(p, SHOT, OUTPUT)
    if not shot:
        for r in SHOT_INTL:
            shot = _near(p, r, OUTPUT) or next((x for x in (_near(p, r, o) for o in OUTPUT_INTL) if x), None)
            if shot:
                break
    return _refusal("screenshot", shot) if shot else None


# The site's prompt templates (src/lib/media-gen/simple.ts defaultPrompt and inlinePrompt): their fixed sentences.
_NO_FAKE_EVIDENCE = "screenshots, terminals, logs, dashboards, charts, badges or test results"
COVER_LEAD = "Editorial cover illustration for a technology article titled"
INLINE_LEAD = "Illustration for a section of a technology article titled"
_FIXED = (
    "Clean, modern, professional style suitable for a blog header. No text, letters, logos or watermarks.",
    f"Clean, modern, professional explanatory style that makes the idea easy to grasp. No text, letters, logos, watermarks, {_NO_FAKE_EVIDENCE}.",
    "Show this one idea as a single clear visual.",
)


def is_site_template(prompt: str) -> bool:
    p = " ".join(prompt.split())
    return p.startswith(COVER_LEAD) or p.startswith(INLINE_LEAD)


def site_template_words(prompt: str) -> str:
    """The article's own words in a site-built prompt, without the template's fixed sentences (simple.ts
    siteTemplateWords). Text not in the template's shape comes back whole."""
    p = " ".join(prompt.split())
    for fixed in _FIXED:
        p = " ".join(p.split(fixed))
    for lead in (COVER_LEAD, INLINE_LEAD):
        if p.startswith(lead):
            p = p[len(lead) :]
    return " ".join(" ".join(p.split("The section is about:")).split())


def without_avoid(prompt: str) -> str:
    """A prompt without its trailing "Avoid: …" clause (the web app's composePrompt and the crew's final_prompt end
    with one): the things to leave out are not things asked for."""
    head, sep, _ = prompt.rpartition(" Avoid: ")
    return head if sep else prompt


def check_prompt(prompt: str, *, as_written: bool) -> Refusal | None:
    """The check before an image call. A prompt sent as written that has the site template's shape was built by the
    site (the web app checked the person's prompts in full when it recorded them; a site prompt is checked on its
    article words, so a typed prompt that only starts like the template gets no weaker check than it did there). The
    crew's own prompt is always checked in full."""
    if as_written and is_site_template(prompt):
        return fake_evidence_in_article_words(site_template_words(prompt))
    return fake_evidence(prompt)
