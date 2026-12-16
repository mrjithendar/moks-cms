"""MOKS Lab runner: an outbound-only agent on the linux-lab VPS (D-404, KAN-190). Standard library only."""

from pathlib import Path

_VERSION_FILE = Path(__file__).resolve().parent.parent / "VERSION"


def version() -> str:
    try:
        text = _VERSION_FILE.read_text(encoding="utf-8").strip()
    except OSError:
        return "0.0.0+unknown"
    return text[:40] or "0.0.0+unknown"
