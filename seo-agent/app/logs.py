"""Process logging: one JSON object per line on stderr.

The format string this replaces only looked like JSON: a quote or a newline in a message broke the line, tracebacks
were printed as extra plain-text lines, and the fields passed with `extra=` (event, tool, ref, …) were dropped, so the
reference an MCP client is shown for a failed tool call could not be found in the logs.
"""

from __future__ import annotations

import json
import logging
import os
from collections.abc import Mapping
from typing import Any

from .redaction import redact, redact_text

# Attributes every LogRecord carries. Anything else on a record was passed with `extra=` and is logged as a field.
_RECORD_ATTRS = frozenset(logging.LogRecord("", 0, "", 0, "", None, None).__dict__) | {"message", "asctime", "taskName"}


def log_fields(fields: Mapping[str, Any], prefix: str) -> dict[str, Any]:
    """`extra=` fields from a dict whose keys this code does not choose (a web app answer, a result dict). logging raises
    KeyError ("Attempt to overwrite 'created' in LogRecord") for a key a LogRecord already has (name, msg, args,
    created, …), which fails the flow that logged it: such a key gets `<prefix>_` in front."""
    return {(f"{prefix}_{k}" if k in _RECORD_ATTRS else k): v for k, v in fields.items()}
# extra={RUN_ONLY: {...}}: fields for the flow run's own log (the admin run page, app/run_history.py), never for stderr →
# Loki: a document preview, say, which holds Search Console data that Loki's readers should not get.
RUN_ONLY = "run_only"


def _context() -> dict[str, str]:
    """trace_id/span_id of the current span (Grafana links a Loki line to its Jaeger trace), the flow run id and the
    run's correlation id."""
    out: dict[str, str] = {}
    try:
        from .tracing import current_ids

        ids = current_ids()
        if ids:
            out["trace_id"], out["span_id"] = ids
        from .runs import CURRENT_CORRELATION_ID, CURRENT_RUN_ID

        run_id = CURRENT_RUN_ID.get()
        if run_id:
            out["run_id"] = run_id
        correlation = CURRENT_CORRELATION_ID.get()
        if correlation:  # D-176: one id for a chain of workflow runs
            out["correlation_id"] = correlation
    except Exception:  # noqa: S110 - a log line must never fail because of its context
        pass
    return out


class JsonFormatter(logging.Formatter):
    """One JSON object per record. Secrets are redacted (app/redaction.py): by key in the `extra=` fields, by shape in
    the message and the traceback, so a credential in an exception or a misnamed field never reaches Loki."""

    def format(self, record: logging.LogRecord) -> str:
        out: dict[str, Any] = {"level": record.levelname, "logger": record.name, "msg": redact_text(record.getMessage())}
        fields = {key: value for key, value in record.__dict__.items() if key not in _RECORD_ATTRS and key not in out and key != RUN_ONLY}
        out.update(redact(fields))
        for key, value in _context().items():
            out.setdefault(key, value)  # a field passed with extra= (e.g. a crew thread's run_id) wins
        if record.exc_info:
            out["exc"] = redact_text(self.formatException(record.exc_info))
        if record.stack_info:
            out["stack"] = self.formatStack(record.stack_info)
        return json.dumps(out, ensure_ascii=False, default=str)


# D-274: client libraries that log every request at INFO. httpx wrote one "HTTP Request: GET https://10.43.0.1/..." line
# per Kubernetes API poll (the lab manager checks its pods every second), which buried the lab's own lines. They log
# warnings and errors still; LOG_LEVEL=DEBUG brings their request lines back.
QUIET_LOGGERS = ("httpx", "httpcore")


def configure_logging() -> None:
    """Root logger → stderr as JSON lines, at LOG_LEVEL (default INFO). Does nothing if logging is already set up."""
    handler = logging.StreamHandler()
    handler.setFormatter(JsonFormatter())
    level = os.environ.get("LOG_LEVEL", "INFO").upper()
    logging.basicConfig(level=level, handlers=[handler])
    if level != "DEBUG":
        for name in QUIET_LOGGERS:
            logging.getLogger(name).setLevel(logging.WARNING)
