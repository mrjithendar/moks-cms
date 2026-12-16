"""Phase 10 flagship demonstration (D-349): PostgreSQL backup and recovery, verified end to end.

Runs the fixture tests/fixtures/lab/postgresql-backup-recovery.mdx in disposable local PostgreSQL servers (Unix socket
only, removed afterwards; see app/execution/lab_demo.py) and writes verification-report.json and .md to --out.
Exit code 0 only when every example passed and cleanup was verified.

    cd seo-agent && uv run python scripts/lab_flagship_demo.py --out /tmp/flagship
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.execution.lab_demo import PG_FIXTURE, report_markdown, run_fixture, write_report


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--fixture", type=Path, default=PG_FIXTURE)
    ap.add_argument("--out", type=Path, default=Path("lab-flagship-report"))
    args = ap.parse_args()
    report = run_fixture(args.fixture)
    j, m = write_report(report, args.out)
    sys.stdout.write(report_markdown(report))
    sys.stdout.write(f"\nWrote {j} and {m}\n")
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
