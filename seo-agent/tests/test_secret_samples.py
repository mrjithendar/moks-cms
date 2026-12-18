"""KAN-188 (review finding 5): every credential shape in tests/fixtures/secret_samples.json is redacted by the run-log
redaction (app/redaction.py) and by the lab output redaction (app/tools redact, which lab.py redact_terminal_output
uses); ordinary text is left alone. The same file is checked against the Lab media safety check by
tests/lab-secret-samples.test.ts in the site, so the two lists cannot drift apart."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.execution.lab import redact_terminal_output
from app.redaction import redact_text
from app.tools import redact

FIXTURE = json.loads((Path(__file__).parent / "fixtures" / "secret_samples.json").read_text(encoding="utf-8"))
REDACTED = FIXTURE["redacted"]


def _text(sample: dict) -> tuple[str, str]:
    secret = "".join(sample["secret"])
    return sample["before"] + secret + sample.get("after", ""), secret


@pytest.mark.parametrize("sample", REDACTED, ids=[s["name"] for s in REDACTED])
@pytest.mark.parametrize("fn", [redact_text, redact, redact_terminal_output], ids=["run logs", "tools.redact", "lab output"])
def test_every_credential_shape_is_redacted(fn, sample: dict) -> None:
    text, secret = _text(sample)
    out = fn(f"line one\n{text}\nline three")
    assert secret not in out
    assert "[redacted]" in out
    assert out.startswith("line one\n") and out.endswith("\nline three")


@pytest.mark.parametrize("text", FIXTURE["kept"])
@pytest.mark.parametrize("fn", [redact_text, redact], ids=["run logs", "tools.redact"])
def test_ordinary_text_is_left_alone(fn, text: str) -> None:
    assert fn(text) == text
