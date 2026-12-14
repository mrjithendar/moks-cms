"""The links of a draft that the draft check sends to the web app to be checked (KAN-133).

Every http(s) URL in the body: Markdown links, HTML href/src attributes, bare URLs, and URLs inside code. Left out, each
with the reason the run log gives:

- localhost and the names reserved for examples and private networks (example.com/.org/.net, .example, .test,
  .invalid, .localhost, .local, .internal, .lan, home.arpa), and host names without a dot (a service name such as
  http://grafana:3000);
- an IP address that is not public (private, loopback, link-local, reserved, documentation ranges);
- a URL with a port other than 80 or 443 (the guarded fetcher refuses those, so the answer would say nothing);
- a placeholder: a URL with template marks ({, }, <, >, $, *, ...) or words such as "your-", "placeholder",
  "changeme", "xxx"; inside a code block or inline code these are examples the article shows, not links.

The web app checks what is left (HEAD, or a GET without reading the body) through its guarded fetcher, which refuses
private addresses on every hop as well. The lab sandbox never fetches a link: its egress stays shut.
"""

from __future__ import annotations

import ipaddress
import re
from urllib.parse import urlsplit

_URL = re.compile(r"https?://[^\s<>\"'`)\]]+", re.I)
_TRAIL = ".,;:!?"
_FENCE = re.compile(r"^\s{0,3}(`{3,}|~{3,})")
_INLINE_CODE = re.compile(r"(`+)(.+?)\1")
RESERVED_HOSTS = ("example.com", "example.org", "example.net", "home.arpa")
RESERVED_TLDS = ("example", "test", "invalid", "localhost", "local", "internal", "lan")
_PLACEHOLDER = re.compile(r"[{}<>$*]|%7[bd]|\.\.\.|your[-_.]|placeholder|changeme|xxx", re.I)


def _clean(url: str) -> str:
    url = url.rstrip(_TRAIL)
    # A closing parenthesis inside the URL is kept only when it has its opening one (Wikipedia-style paths).
    while url.endswith(")") and url.count("(") < url.count(")"):
        url = url[:-1].rstrip(_TRAIL)
    return url


def _urls_in(text: str) -> list[str]:
    return [u for u in (_clean(m.group(0)) for m in _URL.finditer(text)) if u]


def draft_urls_with_place(body: str) -> list[tuple[str, bool]]:
    """Every URL in the body once (fragment dropped), in order, with whether it first appeared in code."""
    found: dict[str, bool] = {}

    def add(url: str, in_code: bool) -> None:
        key = url.split("#", 1)[0]
        if key and key not in found:
            found[key] = in_code

    fence: str | None = None
    for line in body.splitlines():
        m = _FENCE.match(line)
        if fence is not None:
            if m and m.group(1)[0] == fence[0] and len(m.group(1)) >= len(fence) and not line.strip()[len(m.group(1)) :].strip():
                fence = None
            else:
                for u in _urls_in(line):
                    add(u, True)
            continue
        if m:
            fence = m.group(1)
            continue
        for c in _INLINE_CODE.finditer(line):
            for u in _urls_in(c.group(2)):
                add(u, True)
        for u in _urls_in(_INLINE_CODE.sub(" ", line)):
            add(u, False)
    return list(found.items())


def skip_reason(url: str, in_code: bool) -> str | None:
    """Why a URL is not checked, or None to check it."""
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        return "not a valid URL"
    host = (parts.hostname or "").lower().rstrip(".")
    if not host:
        return "not a valid URL"
    if _PLACEHOLDER.search(url):
        return "an example in a code block" if in_code else "a placeholder, not a real address"
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        ip = None
    if ip is not None:
        return None if ip.is_global else "a private or reserved IP address"
    if host == "localhost" or host.split(".")[-1] in RESERVED_TLDS or any(host == d or host.endswith("." + d) for d in RESERVED_HOSTS):
        return "localhost, or a name reserved for examples or private networks"
    if "." not in host:
        return "a host name without a domain (a local service)"
    if port not in (None, 80, 443):
        return f"port {port} (only 80 and 443 are checked)"
    return None


def draft_links(body: str) -> tuple[list[str], list[tuple[str, str]]]:
    """The URLs to check, and the ones left out with the reason."""
    check: list[str] = []
    skipped: list[tuple[str, str]] = []
    for url, in_code in draft_urls_with_place(body):
        why = skip_reason(url, in_code)
        if why:
            skipped.append((url, why))
        else:
            check.append(url)
    return check, skipped
