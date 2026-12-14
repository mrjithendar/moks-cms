"""KAN-133: the draft check sends every link in a draft to the web app (HEAD requests from its guarded fetcher, never
the lab); a broken or unreachable link is a warning flag, a site that refuses bots is not."""

from __future__ import annotations

import logging

import pytest

from app.execution.links import draft_links, skip_reason
from tests.conftest import FakeWebApp
from tests.test_drafting_and_lab import _lab_flow

BODY = """## Install

Read [the docs](https://kubernetes.io/docs/home/) and https://helm.sh/docs/intro/install/. See also
[a gone page](https://gone.example.org/x) — no wait, that is reserved: [real gone](https://old.vendor.io/page#setup).

Inline `curl https://your-domain.com/api` is an example, and so is `http://localhost:8080/healthz`.

```bash
curl -fsSL https://get.helm.sh/helm-v3.16.0-linux-amd64.tar.gz -o helm.tgz
curl http://my-service.default.svc.cluster.local:8080/
curl https://api.example.com/v1/items
curl http://10.0.0.12/metrics
curl https://${HOST}/v1
open http://grafana:3000
```

Bot wall: [docs](https://www.bot-wall.io/guide). Dead host: [x](https://nxdomain.dev/).
"""


def test_links_to_check_and_the_ones_left_out() -> None:
    check, skipped = draft_links(BODY)
    assert check == [
        "https://kubernetes.io/docs/home/",
        "https://helm.sh/docs/intro/install/",
        "https://old.vendor.io/page",
        "https://get.helm.sh/helm-v3.16.0-linux-amd64.tar.gz",
        "https://www.bot-wall.io/guide",
        "https://nxdomain.dev/",
    ]
    why = dict(skipped)
    assert why["https://gone.example.org/x"].startswith("localhost, or a name reserved")
    assert why["https://your-domain.com/api"] == "an example in a code block"
    assert why["http://localhost:8080/healthz"].startswith("localhost")
    assert why["http://my-service.default.svc.cluster.local:8080/"].startswith("localhost, or a name reserved")
    assert why["https://api.example.com/v1/items"].startswith("localhost, or a name reserved")
    assert why["http://10.0.0.12/metrics"] == "a private or reserved IP address"
    assert why["https://${HOST}/v1"] == "an example in a code block"
    assert why["http://grafana:3000"] == "a host name without a domain (a local service)"


@pytest.mark.parametrize(
    ("url", "in_code", "skipped"),
    [
        ("https://8.8.8.8/", False, False),
        ("http://169.254.169.254/latest/meta-data", False, True),
        ("http://[::1]/", False, True),
        ("https://docs.python.org:8443/x", False, True),
        ("https://example.com", False, True),
        ("https://placeholder.dev/x", False, True),
        ("https://github.com/argoproj/argo-cd", True, False),
    ],
)
def test_skip_rules(url: str, in_code: bool, skipped: bool) -> None:
    assert (skip_reason(url, in_code) is not None) is skipped


async def test_broken_links_are_warnings_and_bot_walls_are_not(web: FakeWebApp, caplog: pytest.LogCaptureFixture) -> None:
    web.link_answers = {
        "https://old.vendor.io/page": {"status": "broken", "httpStatus": 404},
        "https://www.bot-wall.io/guide": {"status": "blocked", "httpStatus": 403},
        "https://nxdomain.dev/": {"status": "error", "error": "Request failed: getaddrinfo ENOTFOUND nxdomain.dev"},
    }
    flow = _lab_flow(web, BODY, lab_run=lambda blk: None)
    caplog.set_level(logging.INFO)
    await flow.verify()
    sent = [b for name, b in web.calls if name == "check_links"]
    assert len(sent) == 1 and len(sent[0]["urls"]) == 6
    flags = [f for f in flow.state.document["fact_check_flags"] if f["reason"].startswith("Link check:")]
    assert [(f["claim"], f["severity"]) for f in flags] == [("https://old.vendor.io/page", "warning"), ("https://nxdomain.dev/", "warning")]
    assert "broken (HTTP 404)" in flags[0]["reason"] and "wrong endpoint" in flags[1]["reason"]
    finished = next(r for r in caplog.records if getattr(r, "event", "") == "link_check_finished")
    assert "6 links checked, 3 working" in finished.getMessage()
    assert "1 site refusing automated checks" in finished.getMessage() and "2 warnings" in finished.getMessage()
    assert any(getattr(r, "event", "") == "link_check_started" and "8 links left out" in r.getMessage() for r in caplog.records)


async def test_a_draft_without_links_asks_nothing(web: FakeWebApp) -> None:
    flow = _lab_flow(web, "## Intro\n\nNo links here.\n", lab_run=lambda blk: None)
    await flow.verify()
    assert not [c for c in web.calls if c[0] == "check_links"]
