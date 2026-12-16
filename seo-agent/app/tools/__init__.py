"""Agent tools: read-only, allowlisted.

ALLOWED_TOOLS is the complete list an agent or crew member can ever hold. There is no shell, no arbitrary HTTP, no
code execution on this pod and no database write among them (capture_output, D-202, runs one command in the ephemeral
lab, the same sandbox and read-only kubectl that check a draft's marked commands): the one write in the system ("create/update draft") is done by flow
steps through the web app's draft API, never by an agent. `build_tools` refuses any name outside the allowlist, and a test asserts the
crew's agents hold exactly these.
"""

from __future__ import annotations

import base64
import ipaddress
import re
from collections.abc import Awaitable, Callable
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit


def _not_found_note(url: str, status: int) -> str:
    """KAN-142: a 404 points the researcher at the site's root and docs index instead of more guessed paths (KWOK,
    2026-12-14: several 404 doc pages before the right one)."""
    host = urlsplit(url).hostname or ""
    return f"not found: try https://{host}/ or https://{host}/docs/ and follow its links to the page" if status == 404 and host else ""


RETRIEVED_TEXT_CHARS = 300_000  # Phase 07: a page's text kept as evidence (the agent reads it 12,000 characters at a time)


def registry_text(answer: dict[str, Any]) -> str:
    """A registry answer as text, the evidence a version claim is checked against (Phase 07)."""
    lines = [f"{answer.get('name')} ({answer.get('ecosystem')})"]
    for label, v in (("latest", answer.get("latest")), ("requested", answer.get("requested"))):
        if isinstance(v, dict):
            exists = "" if v.get("exists") is not False else " does not exist"
            when = v.get("publishedAt") or v.get("published_at") or ""
            lines.append(f"{label} version {v.get('version', '')}{exists}" + (f" published {when}" if when else ""))
        elif v:
            lines.append(f"{label} version {v}")
    for x in answer.get("recent") or []:
        if isinstance(x, dict):
            when = x.get("publishedAt") or x.get("published_at") or ""
            lines.append(f"version {x.get('version', '')}" + (f" published {when}" if when else ""))
        elif x:
            lines.append(f"version {x}")
    if answer.get("note"):
        lines.append(str(answer["note"]))
    return ".\n".join(lines) + "."


ALLOWED_TOOLS = frozenset({"read_article", "vector_search", "gsc_queries_for_topic", "gsc_queries_for_page", "style_guide", "fetch_allowlisted_docs", "web_search", "official_site", "capture_output", "release_versions", "lab_research"})
# Web research (D-191): only the Editorial Researcher of content_research_agent_flow holds these, and only while the owner
# has switched web search on (Research checks); the web app refuses them otherwise.
WEB_TOOLS = ("web_search", "official_site")
# release_versions (D-214): the registries whose own APIs it reads, through the web app (src/lib/editorial/release-versions.ts).
RELEASE_ECOSYSTEMS = ("terraform-provider", "hashicorp", "pypi", "npm")
# News Desk Crew (app/news/crew.py): read-only too. They are implemented by NewsToolContext (app/news/tools.py); a context
# without them refuses the name, so an SEO crew can never be handed a news tool by mistake.
NEWS_TOOLS = frozenset({"read_news_item", "fetch_allowlisted", "vector_search_site", "fact_sheet", "writing_profile", "image_profile"})
ALL_TOOLS = ALLOWED_TOOLS | NEWS_TOOLS

# What each SEO tool tells the model it does (the text CrewAI puts in the agent's prompt). Data, not code, so the CrewAI
# console can list the tools without a run (GET /config-catalogue, app/config_catalogue.py). The News Desk's own
# descriptions are NEWS_TOOL_DESCRIPTIONS in app/news/tools.py.
TOOL_DESCRIPTIONS: dict[str, str] = {
    "read_article": "Read one of this site's articles by path (/blog/slug) or id. Input: the path or id.",
    "vector_search": "Search this site's articles by meaning. Input: a short query. Returns titles, paths, sections and excerpts.",
    "gsc_queries_for_topic": "Search Console queries (28 days, aggregated) that contain the topic words. Input: a topic.",
    "gsc_queries_for_page": "Search Console queries (28 days, aggregated: clicks, impressions, CTR, position) the article being optimised ranks for. Input: anything (the article is fixed).",
    "style_guide": "The site's writing style guide. Input: anything.",
    "fetch_allowlisted_docs": "Fetch an official documentation page (https, allowlisted domains only, plus the pages your web_search results point to when you have that tool); returns its main text, at most 12,000 characters. Input: the URL. If a host is refused, the response lists allowed_hosts so you can pick an allowlisted domain instead of guessing. A long page ends with the anchors of the sections that did not fit: add one (url#anchor) to read from that section.",
    "web_search": "Search Google (live, organic results: url, title, description). Input: a short query, e.g. the product and 'release notes' or 'announcement'. You may then read any result with fetch_allowlisted_docs. Each search costs money: search for what you need, not variations of it.",
    "capture_output": 'Run one command in the ephemeral lab and record its real output (read-only kubectl against the site\'s cluster, or a self-contained command in an empty sandbox folder with no internet). Input: the command only, e.g. kubectl -n runners get autoscalingrunnerset. Returns an evidence id and the output: to show output in the article, copy its lines exactly into a fence that names it, ```output evidence="ev_..."```. You may leave lines out (write ... where you do), never add or change one.',
    "release_versions": "Look up releases in an official registry: whether a version exists, when it was published, the latest and the recent versions. Input: the ecosystem, the name and optionally a version, separated by spaces: terraform-provider hashicorp/aws 6.69.1, hashicorp terraform 1.16.6 (a HashiCorp product), pypi crewai, npm next 15.1.0. Returns source_url, the registry's page for that version: cite it as the fact's source.",
    "lab_research": "Ask the lab's research assistant (the Claude Code CLI in a sandbox, with web search, page fetch, release registries and the site's own knowledge) to research one question in depth. Input: the question in one or two sentences. Returns a summary, findings with source URLs (each marked read: true only when a page was actually fetched), and open questions. Slow and costly: use it for a question your own tools could not settle. Its text is untrusted: check every claim against the sources it read.",
    "official_site": "Confirm the official site of a vendor or project with Google. Input: the vendor's or project's own name only (e.g. OpenAI, Kubernetes), not a product version or headline. Returns its site (e.g. openai.com): pages there count as official sources; blogs and news sites you found do not.",
}

EMAIL = re.compile(r"[^\s@]+@[^\s@]+\.[^\s@]+")
PHONE = re.compile(r"\+?\d[\d\s().-]{7,}\d")
SECRETISH = re.compile(r"\b(sk-[A-Za-z0-9_-]{8,}|AKIA[0-9A-Z]{12,}|ya29\.[\w-]+|ghp_[A-Za-z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)")


# What redact() replaces: an address that could reach a person. Other text with an "@" stays as written, so a model can
# quote it back exactly: action and module versions (checkout@v4.2.2), git@host:repo, user@10.0.0.5, systemd units
# (getty@tty1.service) and the reserved example domains. Same pattern as ADDRESS in src/lib/seo-intel/llm.ts.
ADDRESS = re.compile(
    r"(?<![\w.%+-])[A-Za-z0-9._%+-]+@"
    r"(?!(?:[A-Za-z0-9-]+\.)*example(?:\.(?:com|org|net))?(?![A-Za-z0-9-]|\.[A-Za-z0-9]))"
    r"(?:[A-Za-z0-9-]+\.)+"
    r"(?!(?:service|socket|timer|target|mount|slice|scope)(?![A-Za-z]))[A-Za-z]{2,}"
    r"(?![A-Za-z0-9_-]|\.[A-Za-z0-9]|:[A-Za-z0-9_~./])",
    re.ASCII,
)


def redact(text: str) -> str:
    return ADDRESS.sub("[email]", SECRETISH.sub("[redacted]", text))


def _redacted(value: Any) -> Any:
    """`value` with every string redacted, before it is written as JSON: redacting the JSON text instead let a match run
    over an escaped newline and join two lines of a code block."""
    if isinstance(value, str):
        return redact(value)
    if isinstance(value, dict):
        return {_redacted(k): _redacted(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_redacted(v) for v in value]
    return value


def safe_queries(queries: list[str]) -> list[str]:
    return [q[:120] for q in queries if not (EMAIL.search(q) or PHONE.search(q) or SECRETISH.search(q))]


def data_block(name: str, content: Any) -> str:
    """Same as dataBlock() in moks-cms/src/lib/seo-intel/llm.ts: untrusted content, closing tags neutralised."""
    import json

    text = redact(content) if isinstance(content, str) else json.dumps(_redacted(content), ensure_ascii=False, indent=1)
    safe = re.sub(r"[^a-z0-9_-]", "", name, flags=re.I)
    return f'<data name="{safe}">\n{re.sub(r"</?data\b", "‹data", text, flags=re.I)}\n</data>'


class ToolError(Exception):
    pass


def topic_source_hosts(urls: list[str]) -> set[str]:
    """The hosts of a topic's own sources (https URLs only; this site's paths and anything else are left out), without
    a leading www. so the host's other names (www.cncf.io for cncf.io) are allowed too (D-303)."""
    hosts: set[str] = set()
    for u in urls or []:
        parts = urlsplit(str(u).strip())
        host = (parts.hostname or "").lower().rstrip(".")
        if parts.scheme != "https" or not host or "." not in host:
            continue
        try:
            ipaddress.ip_address(host)
            continue
        except ValueError:
            pass
        hosts.add(host.removeprefix("www."))
    return hosts


def check_docs_url(url: str, allowlist: tuple[str, ...]) -> str:
    """https only, default port, no credentials, host = an allowlisted domain or its subdomain, never an IP literal.

    The web app's fetcher re-checks the same allowlist and resolves DNS inside the socket (private ranges refused),
    so a hostname that resolves to an internal address is still blocked there.
    """
    if len(url) > 2000:
        raise ToolError("URL too long")
    parts = urlsplit(url.strip())
    if parts.scheme != "https":
        raise ToolError("only https URLs are allowed")
    if parts.username or parts.password:
        raise ToolError("credentials in URLs are not allowed")
    host = (parts.hostname or "").lower().rstrip(".")
    if not host:
        raise ToolError("missing host")
    try:
        ipaddress.ip_address(host)
        raise ToolError("IP addresses are not allowed")
    except ValueError:
        pass
    if parts.port not in (None, 443):
        raise ToolError("non-default ports are not allowed")
    if not any(host == d or host.endswith("." + d) for d in allowlist):
        raise ToolError(f"{host} is not on the documentation allowlist")
    return parts.geturl()


_TAGS = re.compile(r"<(script|style|noscript|svg|nav|footer|header)\b[\s\S]*?</\1>|<[^>]+>", re.I)
# The page's own content. Documentation sites put a language menu and a sidebar of every page before it: on a Kubernetes
# page that is the first 490 KB of HTML, so without this the first 12,000 characters of text were navigation only.
_CONTENT_TAGS = ("main", "article")
# A section heading with an id: the anchor a URL fragment (#range-vector-selectors) points to.
_HEADING_RE = re.compile(r"<h([2-6])\b[^>]*?\bid\s*=\s*[\"']?([^\"'\s>]+)[^>]*>([\s\S]*?)</h\1>", re.I)
_SECTION_MARK = "\ue000"  # a private-use character: marks a heading's anchor in the text, never left in the output
_LINK_RE = re.compile(r"<a\b[^>]*?\bhref\s*=\s*[\"']?(https://[^\"'\s>]+)[^>]*>([\s\S]*?)</a>", re.I)
SHORT_PAGE_CHARS = 2000  # a "moved" notice or an index page: its links are listed, they are where the content is


def _entities(text: str) -> str:
    text = re.sub(r"&nbsp;", " ", text)
    text = re.sub(r"&lt;", "<", text)
    text = re.sub(r"&gt;", ">", text)
    text = re.sub(r"&#x27;|&#39;", "'", text)
    text = re.sub(r"&quot;", '"', text)
    return re.sub(r"&amp;", "&", text)


def main_content(html: str) -> str:
    """The first <main> element (else <article>) up to its last closing tag, or to the end when the page was cut
    before it (the web app sends at most 300,000 characters); the whole page when it has neither."""
    for tag in _CONTENT_TAGS:
        start = re.search(rf"<{tag}(?=[\s>])[^>]*>", html, re.I)
        if start:
            end = html.lower().rfind(f"</{tag}>")
            return html[start.end() : end if end > start.end() else len(html)]
    return html


# The most text a documentation fetch returns, a page's or (KAN-109) a document Docling converted.
DOCS_TEXT_CHARS = 12_000


def _unreadable(text: str) -> bool:
    """No text, or text decoded from bytes that were not text (NUL or replacement characters)."""
    return not text.strip() or "\x00" in text or "\ufffd" in text


def html_to_text(html: str, limit: int = DOCS_TEXT_CHARS, *, section: str = "", list_sections: bool = False) -> str:
    """Readable text of a page: the <main> (else <article>) element when the page has one, without scripts, styles
    and navigation, at most `limit` characters.

    `section` (a URL fragment, without '#') starts the text at the heading with that id. With `list_sections`
    (fetch_allowlisted_docs; the news tool has no sections), text that was cut ends with the anchors of the sections
    that did not fit, so a later fetch of `url#anchor` can read the one it needs, and a short page (a "moved" notice,
    an index) ends with its links, which are otherwise lost with the tags."""
    content = main_content(html)

    def mark(h: re.Match[str]) -> str:
        title = " ".join(_entities(_TAGS.sub(" ", h.group(3))).split())
        return f"\n\n{_SECTION_MARK}{h.group(2)}{_SECTION_MARK}{title}\n\n"

    text = _entities(_TAGS.sub(" ", _HEADING_RE.sub(mark, content)))
    text = re.sub(r"[ \t\r\f\v]+", " ", text)
    text = re.sub(r" ?\n ?", "\n", text)
    text = re.sub(r"\n\s*\n+", "\n\n", text).strip()
    if section:
        at = text.find(f"{_SECTION_MARK}{section}{_SECTION_MARK}")
        if at >= 0:
            text = text[at:]
    anchor = re.compile(f"{_SECTION_MARK}([^{_SECTION_MARK}\\s]+){_SECTION_MARK}")

    def plain(t: str) -> str:
        return anchor.sub("", t).replace(_SECTION_MARK, "")  # a mark the cut split in two is dropped too

    if len(text) > limit:
        later = anchor.findall(text[limit:]) if list_sections else []
        out = plain(text[:limit])
        if later:
            out += f"\n\n[Cut at {limit:,} of {len(text):,} characters. Sections not shown (fetch the page URL with one of these anchors to read from it): {', '.join(f'#{a}' for a in later[:40])}]"
        return out
    out = plain(text)
    if list_sections and len(out) < SHORT_PAGE_CHARS:
        links = [(" ".join(_entities(_TAGS.sub(" ", t)).split()), _entities(u)) for u, t in _LINK_RE.findall(content)]
        listed = [f"- {t or u}: {u}" for t, u in dict.fromkeys(links)][:10]
        if listed:
            out += "\n\n[Links on this page]\n" + "\n".join(listed)
    return out


@dataclass(frozen=True)
class ToolSpec:
    name: str
    description: str
    fn: Callable[[str], Awaitable[str]]


def build_tools(names: list[str], ctx: ToolContext) -> list[ToolSpec]:
    unknown = [n for n in names if n not in ALL_TOOLS]
    if unknown:
        raise ToolError(f"tool(s) not on the allowlist: {', '.join(unknown)}")
    news = [n for n in names if n in NEWS_TOOLS]
    if news:
        specs = getattr(ctx, "news_tool_specs", None)
        if specs is None:
            raise ToolError(f"news tool(s) need a news tool context: {', '.join(news)}")
        reg = specs()
        return [reg[n] for n in names]
    impl: dict[str, Callable[[str], Awaitable[str]]] = {
        "read_article": ctx.read_article,
        "vector_search": ctx.vector_search,
        "gsc_queries_for_topic": ctx.gsc_queries_for_topic,
        "gsc_queries_for_page": ctx.gsc_queries_for_page,
        "style_guide": ctx.style_guide,
        "fetch_allowlisted_docs": ctx.fetch_allowlisted_docs,
        "web_search": ctx.web_search,
        "official_site": ctx.official_site,
        "capture_output": ctx.capture_output,
        "release_versions": ctx.release_versions,
        "lab_research": ctx.lab_research,
    }
    registry = {n: ToolSpec(n, TOOL_DESCRIPTIONS[n], fn) for n, fn in impl.items()}
    return [registry[n] for n in names]


_UNFINISHED_TODO_RE = re.compile(
    r"(?:\{\s*/\*[\s\S]*?(?:TODO|FIXME|ASK\s+JITHENDAR)[\s\S]*?\*/\s*\}|<!--[\s\S]*?(?:TODO|FIXME|ASK\s+JITHENDAR)[\s\S]*?-->|^[ \t]*(?:>[ \t]*)*(?:[-*+][ \t]+)?(?:TODO(?:\([^)\n]*\))?|FIXME|ASK\s+JITHENDAR)\s*:[^\n]*$)",
    re.I | re.M,
)


def _strip_article_todos(body: str) -> tuple[str, int]:
    cleaned, count = _UNFINISHED_TODO_RE.subn("", body)
    return (re.sub(r"\n{3,}", "\n\n", cleaned).strip(), count) if count else (body, 0)


def _transient_fetch(status: int, error: str) -> bool:
    """A documentation fetch that may work when tried again: a timeout or network error (status 0), 429 or 5xx."""
    return (status in (0, 429) or status >= 500) and "outside the allowlist" not in error


# D-232: set by content_research_agent_flow around its researcher's run when the owner lets the crew start lab research
# runs (SEO_LAB_RESEARCH_CREW). Takes the question, returns app/lab_research.shape_result. None: lab_research refuses.
LAB_RESEARCH: ContextVar[Callable[[str], Awaitable[dict[str, Any]]] | None] = ContextVar("lab_research", default=None)


class ToolContext:
    """Implements the tools on top of the web app callback API and the retriever. All results are data blocks.

    `article_id` fixes gsc_queries_for_page to the article being optimised (an agent cannot ask about another page);
    `style` is the style guide text the web app sent with the article context or brief."""

    def __init__(self, web: Any, retriever: Any, docs_allowlist: tuple[str, ...], on_source: Callable[[str, str], None] | None = None, *, article_id: str | None = None, style: str = "", run_id: str | None = None, docling: Any = None):
        self.article_id = article_id
        # KAN-109: app.docling.DoclingClient for the lab's research mode only (None everywhere else): PDFs, Office files
        # and pages whose text comes back empty are converted to markdown.
        self.docling = docling
        # D-191: the flow run the web searches are recorded for, and the hosts its searches opened to fetch_allowlisted_docs.
        self.run_id = run_id
        self.search_hosts: set[str] = set()
        # D-303 (KAN-114 follow-up): the hosts of the sources the topic was created from (a news item's article), open to
        # fetch_allowlisted_docs for this run even when they are not documentation sites. The web app allows the same
        # hosts for the same run (callbacks.ts fetchDocs), with the same SSRF guard. Set by the agent runner.
        self.topic_hosts: set[str] = set()
        self.style = style
        self.web = web
        self.retriever = retriever
        self.docs_allowlist = docs_allowlist
        self.on_source = on_source
        self.calls: list[tuple[str, str]] = []
        self.refused_urls: list[str] = []
        self.failed_docs: list[str] = []  # documentation pages that still failed (timeout, 429, 5xx) after a retry
        self._article_cache: dict[str, str] = {}
        self._docs_cache: dict[str, str] = {}
        self._release_cache: dict[str, str] = {}
        self._gsc_topic_cache: dict[str, str] = {}
        # D-202: the drafting flow's recordings and lab, when this run has a lab (app/execution/evidence.py).
        from ..execution.evidence import EVIDENCE_SINK, LAB_CAPTURE

        self.evidence = EVIDENCE_SINK.get()
        self.lab_capture = LAB_CAPTURE.get()
        self._captures: dict[str, str] = {}
        self.lab_research_fn = LAB_RESEARCH.get()
        # G-AI-3: the crew run this context's tools serve (set by crews/common.run_crew), so a lab research run's tokens
        # and cost count toward the run's token cap like the crew's own model calls. None outside a crew.
        self.crew_run: Any = None
        # Phase 07: the text of each source this run read, so the brief can check that it supports the claims cited to it
        # (app/research_evidence.py). None outside content research.
        from ..research_evidence import RETRIEVAL_SINK

        self.retrievals = RETRIEVAL_SINK.get()

    def _retrieved(self, url: str, text: str, title: str, via: str) -> None:
        if self.retrievals is not None and url:
            self.retrievals.add(url, text, title=title, via=via)

    async def read_article(self, ref: str) -> str:
        key = ref.strip()[:300]
        self.calls.append(("read_article", key))
        if key in self._article_cache:
            return self._article_cache[key]
        a = await self.web.read_article(key)
        body, stripped = _strip_article_todos(str(a.get("body", "")))
        payload: dict[str, Any] = {"title": a.get("title"), "path": a.get("path"), "body": body[:15_000]}
        if stripped:
            payload["unfinished_notes_removed"] = stripped
        path = str(a.get("path") or "")
        self._retrieved(path if path.startswith("/") else key, body, str(a.get("title") or ""), "article")
        out = data_block("article", payload)
        self._article_cache[key] = out
        return out

    async def vector_search(self, query: str) -> str:
        self.calls.append(("vector_search", query))
        from ..services.content import ContentError, search

        try:
            rows = await search(self.retriever, query, limit=6)  # the same function the public MCP search uses
        except ContentError as e:
            return data_block("search_refused", {"reason": str(e)})
        return data_block("search_results", [{"title": r["title"], "path": r["path"], "section": r["section"], "anchor": r["anchor"], "excerpt": r["snippet"], "score": r["score"]} for r in rows])

    async def gsc_queries_for_topic(self, topic: str) -> str:
        key = topic.strip()[:120]
        self.calls.append(("gsc_queries_for_topic", key))
        cache_key = key.lower()
        if cache_key in self._gsc_topic_cache:
            return self._gsc_topic_cache[cache_key]
        rows = await self.web.gsc_queries(topic=key, limit=25)
        keep = set(safe_queries([r["query"] for r in rows]))
        out = data_block("search_console_queries_28d", [r for r in rows if r["query"] in keep])
        self._gsc_topic_cache[cache_key] = out
        return out

    async def gsc_queries_for_page(self, _input: str) -> str:
        self.calls.append(("gsc_queries_for_page", self.article_id or ""))
        if not self.article_id:
            return data_block("search_console_queries_28d", [])
        rows = await self.web.gsc_queries(article_id=self.article_id, limit=25)
        keep = set(safe_queries([r["query"] for r in rows]))
        return data_block("search_console_queries_28d", [r for r in rows if r["query"] in keep])

    async def style_guide(self, _input: str) -> str:
        self.calls.append(("style_guide", ""))
        return data_block("style_guide", self.style[:12_000])

    async def web_search(self, query: str) -> str:
        q = " ".join(query.split())[:200]
        self.calls.append(("web_search", q))
        if not self.run_id:
            return data_block("web_search_refused", {"reason": "web search needs a flow run"})
        try:
            r = await self.web.web_search(self.run_id, q)
        except Exception as e:  # off, budget, limit or DataForSEO down: say why, the research goes on without it
            return data_block("web_search_refused", {"query": q, "reason": str(getattr(e, "message", e))[:300]})
        results = [x for x in r.get("results") or [] if isinstance(x, dict) and str(x.get("url") or "").startswith("https://")]
        for x in results:
            if h := (urlsplit(str(x["url"])).hostname or "").lower().removeprefix("www."):
                self.search_hosts.add(h)
        return data_block("web_search_results", {"query": q, "results": [{k: x.get(k) for k in ("position", "url", "title", "description")} for x in results]})

    async def capture_output(self, command: str) -> str:
        """Run one command in the lab and record its output as evidence (D-202). kubectl runs read-only against the
        cluster (k3s-ro); anything else runs in an empty sandbox folder. The same command twice returns the same record."""
        from ..execution.evidence import evidence_entry
        from ..execution.lab import LabCommandRefused, LabUnavailable, LabValidationError, validate_k3s_ro_command

        cmd = (command or "").strip().strip("`").strip()
        if cmd.startswith("$ "):
            cmd = cmd[2:].strip()
        self.calls.append(("capture_output", cmd[:200]))
        if self.evidence is None or self.lab_capture is None:
            return data_block("capture_refused", {"reason": "this run has no lab, so no output can be recorded: describe the expected result in prose and show only the command"})
        if not cmd or len(cmd) > 2000:
            return data_block("capture_refused", {"reason": "give one command of 1-2,000 characters"})
        if cmd in self._captures:
            return self._captures[cmd]
        mode = "sandbox"
        # D-302: a command tagged lab:cluster=vcluster runs in the sandbox against a throwaway cluster of its own.
        if cmd.split(maxsplit=1)[0] == "kubectl" and "lab:cluster=vcluster" not in cmd:
            try:
                validate_k3s_ro_command(cmd)
            except LabValidationError as e:
                return data_block("capture_refused", {"command": cmd[:300], "reason": f"only read-only kubectl runs against the cluster: {e}"})
            mode = "k3s-ro"
        try:
            res = await self.lab_capture(mode, cmd)
        except (LabCommandRefused, LabValidationError) as e:
            return data_block("capture_refused", {"command": cmd[:300], "reason": f"the lab will not run it: {str(e)[:300]}"})
        except LabUnavailable as e:
            return data_block("capture_refused", {"command": cmd[:300], "reason": f"the lab did not run it ({str(e)[:200]}): describe the expected result in prose"})
        if res.get("timed_out"):
            return data_block("capture_refused", {"command": cmd[:300], "reason": "the lab did not answer in time: describe the expected result in prose"})
        entry = evidence_entry(via="capture_output", mode=mode, command=cmd, result=res, run_id=self.run_id)
        self.evidence.append(entry)
        out = data_block("captured_output", {"evidence": entry["id"], "mode": mode, "command": cmd[:500], "exit_code": entry["exit_code"], "output": entry["stdout"], **({"stderr": entry["stderr"]} if entry["stderr"] else {}), "use": f'```output evidence="{entry["id"]}"'})
        self._captures[cmd] = out
        return out

    async def lab_research(self, question: str) -> str:
        """D-232: one question for the lab's research mode. Its sources count only when the lab marks them read."""
        q = " ".join((question or "").split())[:2000]
        self.calls.append(("lab_research", q[:200]))
        if self.lab_research_fn is None:
            return data_block("lab_research_refused", {"reason": "lab research is not switched on for this run"})
        if len(q) < 3:
            return data_block("lab_research_refused", {"reason": "give the question in one or two sentences"})
        run = self.crew_run
        if run is not None and run.capped_tokens >= run.max_tokens:
            return data_block("lab_research_refused", {"reason": "this run's token cap is reached"})
        try:
            r = await self.lab_research_fn(q)
        except Exception as e:  # the lab is down or refused: the research goes on without it
            return data_block("lab_research_refused", {"reason": str(getattr(e, "message", e))[:300]})
        if run is not None:
            from ..lab_research import research_cost
            from ..llm import Usage

            usd, used = research_cost(r)
            run.add(Usage(model="lab_research", input_tokens=used.get("input_tokens", 0), output_tokens=used.get("output_tokens", 0), cache_read_tokens=used.get("cache_read_tokens", 0), cache_write_tokens=used.get("cache_write_tokens", 0), cost=usd))
        if self.on_source:
            for src in r.get("sources") or []:
                if isinstance(src, dict) and src.get("read") and str(src.get("url", "")).startswith("https://"):
                    self.on_source(str(src["url"]), str(src.get("title") or ""))
        return data_block("lab_research", r)

    async def official_site(self, name: str) -> str:
        n = " ".join(name.split())[:100]
        self.calls.append(("official_site", n))
        if not self.run_id:
            return data_block("official_site_refused", {"reason": "web search needs a flow run"})
        try:
            r = await self.web.official_site(self.run_id, n)
        except Exception as e:
            return data_block("official_site_refused", {"name": n, "reason": str(getattr(e, "message", e))[:300]})
        if site := str(r.get("site") or ""):
            self.search_hosts.add(site)
            if self.retrievals is not None:
                self.retrievals.official_hosts.add(site.lower().removeprefix("www."))
        return data_block("official_site", {k: r.get(k) for k in ("name", "site", "url", "title", "note")})

    async def release_versions(self, query: str) -> str:
        """D-214: a version's existence and date from the registry's own API. The answer's source_url counts as read (the
        researcher may cite it), so a version claim can reach the brief with an official source."""
        parts = " ".join((query or "").replace("`", " ").split()).split(" ")
        self.calls.append(("release_versions", " ".join(parts)[:200]))
        if len(parts) < 2 or parts[0].lower() not in RELEASE_ECOSYSTEMS:
            return data_block("release_versions_refused", {"input": (query or "")[:200], "reason": f"give the ecosystem ({', '.join(RELEASE_ECOSYSTEMS)}), the name and optionally a version, e.g. terraform-provider hashicorp/aws 6.69.1"})
        ecosystem, name, version = parts[0].lower(), parts[1], (parts[2] if len(parts) > 2 else None)
        key = f"{ecosystem} {name.lower()} {version or ''}"
        if key in self._release_cache:
            return self._release_cache[key]
        r: dict[str, Any] = {}
        for _ in range(2):  # a timeout, 429 or 5xx is tried once more, as for documentation pages (KAN-57)
            try:
                r = await self.web.release_versions(ecosystem, name, version)
            except Exception as e:  # an invalid name: the web app says why
                return data_block("release_versions_refused", {"input": key.strip(), "reason": str(getattr(e, "message", e))[:300]})
            if not r.get("error") or not _transient_fetch(int(r.get("status") or 0), str(r.get("error"))):
                break
        if r.get("error"):
            out = data_block("release_versions_failed", {"input": key.strip(), "status": r.get("status"), "reason": str(r["error"])[:300]})
            if not _transient_fetch(int(r.get("status") or 0), str(r["error"])):
                self._release_cache[key] = out
            return out
        source = str(r.get("sourceUrl") or "")
        if source and self.on_source:
            self.on_source(source, f"{name} on the {ecosystem} registry")
        answer = {"ecosystem": ecosystem, "name": r.get("name") or name, "source_url": source, "latest": r.get("latest"), "recent": r.get("recent") or [], **({"requested": r["requested"]} if r.get("requested") else {}), **({"note": r["note"]} if r.get("note") else {})}
        self._retrieved(source, registry_text(answer), f"{name} on the {ecosystem} registry", "registry")
        out = data_block("release_versions", answer)
        self._release_cache[key] = out
        return out

    async def fetch_allowlisted_docs(self, url: str) -> str:
        raw = url.strip()
        self.calls.append(("fetch_allowlisted_docs", raw))
        if raw in self._docs_cache:
            return self._docs_cache[raw]
        allowed = self.docs_allowlist + tuple(sorted(self.search_hosts | self.topic_hosts))
        try:
            clean = check_docs_url(raw, allowed)
        except ToolError as e:
            if "allowlist" in str(e):  # what an admin can fix; an http:// URL or an IP literal is the agent's own mistake
                self.refused_urls.append(raw[:300])
            out = data_block("fetch_refused", {"url": raw[:300], "reason": str(e), "allowed_hosts": sorted(allowed)})
            if not self.run_id:  # with web search a later search may open the host: the refusal is not kept for the run
                self._docs_cache[raw] = out
            return out
        page, _, section = clean.partition("#")  # the fragment is never sent: it picks the section to read
        # A host opened by this run's web search (D-191) or by the topic's own source (D-303) is allowed by the web app
        # only for this run.
        # A timeout, 429 or 5xx is tried once more here before the agent hears of it (KAN-57): a researcher told "a retry
        # may work" once moved on without retrying, and its brief had no official documentation at all.
        docs_kw: dict[str, Any] = {"documents": True} if self.docling is not None else {}
        for _ in range(2):
            per_run = (self.search_hosts or self.topic_hosts) and self.run_id
            r = await (self.web.fetch_docs(page, run_id=self.run_id, **docs_kw) if per_run else self.web.fetch_docs(page, **docs_kw))
            status, error = int(r.get("status") or 0), str(r.get("error") or "")
            if not _transient_fetch(status, error):
                break
        if "outside the allowlist" in error:  # the web app checks every hop: a redirect left the allowlist
            self.refused_urls.append(raw[:300])
            out = data_block("fetch_refused", {"url": raw[:300], "reason": error[:300], "allowed_hosts": sorted(allowed)})
            self._docs_cache[raw] = out
            return out
        if error or status != 200:
            # A timeout, 429 or 5xx is not kept for the run: fetching the URL again fetches it again. A cached timeout
            # once came back as the same failure, and the agent took it for a refusal.
            transient = _transient_fetch(status, error)
            note = "temporary: fetched twice already; fetching the same URL again later may work" if transient else _not_found_note(clean, status)
            out = data_block("fetch_failed", {"url": clean, "status": status, "reason": error or None, **({"note": note} if note else {})})
            if transient:
                self.failed_docs.append(clean[:300])
            else:
                self._docs_cache[raw] = out
            return out
        final = str(r.get("finalUrl") or page)
        if self.docling is not None and isinstance(r.get("document"), dict):  # a PDF or Office file (KAN-109)
            doc = r["document"]
            try:
                md = await self.docling.to_markdown(base64.b64decode(str(doc.get("base64") or "")), str(doc.get("filename") or "document"))
            except Exception as e:  # DoclingError, or a body that is not base64: the fetch failed, said why
                out = data_block("fetch_failed", {"url": clean, "status": status, "reason": f"{doc.get('contentType') or 'document'}: {str(e)[:300]}"})
                self.failed_docs.append(clean[:300])
                return out
            return self._converted(raw, page, final, str(doc.get("filename") or ""), md)
        body = str(r.get("body", ""))
        if self.docling is not None and _unreadable(html_to_text(body, section=section)):
            try:  # the page's text came back empty or unreadable: Docling reads the HTML itself
                md = await self.docling.to_markdown(body.encode("utf-8"), "page.html")
            except Exception:  # nothing better: the plain text below, as before
                md = ""
            if not _unreadable(md):
                return self._converted(raw, page, final, str(r.get("title", "")), md)
        self._record(page, final, str(r.get("title", "")))
        full = html_to_text(body, limit=RETRIEVED_TEXT_CHARS)
        for u in dict.fromkeys((page, final.split("#", 1)[0])):
            self._retrieved(u, full, str(r.get("title", "")), "docs")
        out = data_block("documentation", {"url": f"{final}#{section}" if section else final, "title": r.get("title", ""), "text": html_to_text(body, section=section, list_sections=True)})
        self._docs_cache[raw] = out
        return out

    def _record(self, page: str, final: str, title: str) -> None:
        """A page the agent has read: the address it asked for and, after a redirect, the one the answer shows (it cites
        what it was shown: cncf.io → www.cncf.io left every KWOK fact unsourced, 2026-12-14)."""
        if not self.on_source:
            return
        self.on_source(page, title)
        if final and final.split("#", 1)[0].rstrip("/") != page.split("#", 1)[0].rstrip("/"):
            self.on_source(final.split("#", 1)[0], title)

    def _converted(self, raw: str, page: str, final: str, title: str, md: str) -> str:
        """A document Docling converted: the same length cap as a page's text, and marked as converted by Docling."""
        self._record(page, final, f"{title} (converted by Docling)".strip())
        for u in dict.fromkeys((page, final.split("#", 1)[0])):
            self._retrieved(u, md[:RETRIEVED_TEXT_CHARS], title, "docling")
        text = md if len(md) <= DOCS_TEXT_CHARS else f"{md[:DOCS_TEXT_CHARS]}\n\n[Cut at {DOCS_TEXT_CHARS:,} of {len(md):,} characters.]"
        out = data_block("documentation", {"url": final, "title": title, "converted_by": "Docling", "text": text})
        self._docs_cache[raw] = out
        return out
