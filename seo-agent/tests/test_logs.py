"""Log lines are JSON whatever the message holds, and carry the fields passed with `extra=`."""

from __future__ import annotations

import json
import logging
import sys

from app.logs import JsonFormatter


def record(msg: str, *args: object, exc: bool = False, **extra: object) -> logging.LogRecord:
    r = logging.LogRecord("seo_agent", logging.WARNING, __file__, 1, msg, args, sys.exc_info() if exc else None)
    for key, value in extra.items():
        setattr(r, key, value)
    return r


def test_a_message_with_quotes_and_newlines_is_one_valid_json_line() -> None:
    line = JsonFormatter().format(record('article "%s" failed\nsecond line', "ingress-tls"))
    assert "\n" not in line
    assert json.loads(line) == {"level": "WARNING", "logger": "seo_agent", "msg": 'article "ingress-tls" failed\nsecond line'}


def test_extra_fields_are_logged() -> None:
    out = json.loads(JsonFormatter().format(record("mcp tool failed", event="mcp_tool_failed", tool="get_overview", ref="a1b2c3", when=object)))
    assert out["event"] == "mcp_tool_failed" and out["tool"] == "get_overview" and out["ref"] == "a1b2c3"
    assert isinstance(out["when"], str)  # anything JSON cannot hold is written as text, never an error
    # A field may not replace the line's own keys.
    assert json.loads(JsonFormatter().format(record("real", level="FAKE")))["level"] == "WARNING"


def test_a_traceback_stays_inside_the_line() -> None:
    try:
        raise ValueError('boom "quoted"')
    except ValueError:
        line = JsonFormatter().format(record("flow run failed", exc=True, event="flow_failed"))
    assert "\n" not in line
    out = json.loads(line)
    assert out["event"] == "flow_failed" and 'ValueError: boom "quoted"' in out["exc"] and "Traceback" in out["exc"]


def test_log_fields_prefixes_keys_a_log_record_already_has() -> None:
    from app.logs import log_fields

    safe = log_fields({"created": 2, "refreshed": 1, "name": "n"}, "recommendations")
    assert safe == {"recommendations_created": 2, "refreshed": 1, "recommendations_name": "n"}
    logging.getLogger("t").makeRecord("t", logging.INFO, "f", 1, "x", None, None, extra=safe)  # does not raise


def test_no_log_call_can_overwrite_a_log_record_attribute() -> None:
    """logging raises KeyError for an `extra=` key a LogRecord already has, and the flow that logged it fails
    (`name` 2026-11-23/24 in the content flow dispatcher, `created` 2026-11-30 in weekly_recommendations_flow).
    A literal key must not be one of them; a dict copied in with ** from a comprehension (keys chosen elsewhere: a web
    app answer, a result dict) goes through log_fields; one over a tuple of literal keys is chosen here and is checked
    like a literal."""
    import ast
    from pathlib import Path

    from app.logs import _RECORD_ATTRS

    bad: list[str] = []
    for f in sorted((Path(__file__).parents[1] / "app").rglob("*.py")):
        for node in ast.walk(ast.parse(f.read_text())):
            if not isinstance(node, ast.Call):
                continue
            extra = next((k.value for k in node.keywords if k.arg == "extra"), None)
            if not isinstance(extra, ast.Dict):
                continue
            for key, value in zip(extra.keys, extra.values, strict=True):
                where = f"{f.name}:{node.lineno}"
                if isinstance(key, ast.Constant) and key.value in _RECORD_ATTRS:
                    bad.append(f"{where} logs {key.value!r}")
                if key is None and isinstance(value, ast.DictComp):
                    over = value.generators[0].iter
                    if isinstance(over, ast.Tuple | ast.List) and all(isinstance(e, ast.Constant) for e in over.elts):
                        bad += [f"{where} logs {e.value!r}" for e in over.elts if e.value in _RECORD_ATTRS]
                    else:
                        bad.append(f"{where} copies a dict into extra= without log_fields")
    assert not bad, bad
