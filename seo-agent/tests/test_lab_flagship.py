"""Phase 10 flagship (D-349): the PostgreSQL backup and recovery fixture runs end to end in disposable local servers,
and the collector, never the article, decides each example's outcome.

The full run needs PostgreSQL's server programs and a non-root user (PostgreSQL will not start as root). Without them
the full-run tests are skipped locally; CI sets LAB_FLAGSHIP_REQUIRED=1, which turns a skip into a failure there.
"""

from __future__ import annotations

import os
from pathlib import Path

import pytest

from app.execution import lab_demo
from app.execution.verification_record import NOT_PASSED, verify_checksum

REQUIRED = os.environ.get("LAB_FLAGSHIP_REQUIRED") == "1"
CAPTURED = {
    "article_id", "revision_id", "block_id", "command", "environment", "tool_versions", "exit_status", "output",
    "expected_result", "actual_result", "duration_s", "verified_at", "checksum", "outcome",
}


def _can_run() -> str:
    if os.geteuid() == 0:
        return "PostgreSQL refuses to run as root"
    if not lab_demo.pg_bin_dir():
        return "PostgreSQL server programs are not installed"
    return ""


def _need_postgres() -> None:
    why = _can_run()
    if why and REQUIRED:
        pytest.fail(f"LAB_FLAGSHIP_REQUIRED=1 but the flagship cannot run: {why}")
    if why:
        pytest.skip(why)


def _variant(tmp_path: Path, old: str, new: str) -> Path:
    text = lab_demo.PG_FIXTURE.read_text(encoding="utf-8")
    assert old in text, old
    out = tmp_path / "variant.mdx"
    out.write_text(text.replace(old, new, 1), encoding="utf-8")
    return out


def test_fixture_has_the_ten_tutorial_steps_as_eight_marked_blocks() -> None:
    from app.execution.lab import extract_verifiable_blocks

    blocks = extract_verifiable_blocks(lab_demo.PG_FIXTURE.read_text(encoding="utf-8"), max_commands=50)
    assert len(blocks) == 8
    assert all(b.mode == "sandbox" for b in blocks)
    assert all("# lab:session=pgbackup" in b.command for b in blocks)
    joined = "\n".join(b.command for b in blocks)
    for needle in ("initdb", "createdb shop", "pg_dump", "pg_restore --list", "delete from orders", "sock-dst", "md5(", "pg_ctl", "rm -rf"):
        assert needle in joined
    # Servers listen on a Unix socket only, never on TCP.
    assert joined.count("listen_addresses=''") == 2


def test_full_run_passes_and_cleans_up(tmp_path: Path) -> None:
    _need_postgres()
    report = lab_demo.run_fixture()
    assert report["passed"], lab_demo.report_markdown(report)
    records = report["records"]
    assert [r["outcome"] for r in records] == ["passed"] * 8
    assert {r["category"] for r in records} == {"postgresql"}
    for r in records:
        assert CAPTURED <= set(r)
        assert r["collector"] == "local-demo"
        assert r["exit_status"] == 0
        assert r["revision_id"] == report["revision_id"]
        assert verify_checksum(r)
        assert r["tool_versions"].get("postgres")
        assert r["cleanup"]["verified"] is True
    assert report["cleanup"] == {**report["cleanup"], "verified": True, "folder_removed": True, "processes_remaining": 0}
    compare = records[6]["output"]
    assert "row counts match" in compare and "content checksums match" in compare
    j, m = lab_demo.write_report(report, tmp_path / "out")
    assert "Result: PASSED" in m.read_text(encoding="utf-8")
    assert j.stat().st_size > 0


@pytest.mark.parametrize(
    ("old", "new", "block"),
    [
        # The tutorial claims 900 rows remain; the article is wrong, the collector notices.
        ('```output expect="exact"\n900', '```output expect="exact"\n901', 5),
        # A restore that silently loses a row: the comparison block must fail.
        ('pg_restore --exit-on-error -h "$DSTHOST" --dbname=shop "$WORK/shop.dump"',
         'pg_restore --exit-on-error -h "$DSTHOST" --dbname=shop "$WORK/shop.dump"\npsql -h "$DSTHOST" -q -d shop -c "delete from orders where id = 7"', 7),
    ],
)
def test_broken_tutorials_never_pass(tmp_path: Path, old: str, new: str, block: int) -> None:
    _need_postgres()
    report = lab_demo.run_fixture(_variant(tmp_path, old, new))
    assert not report["passed"]
    by_block = {r["block"]: r for r in report["records"]}
    assert by_block[block]["outcome"] == "failed"
    assert all(r["outcome"] == "passed" for b, r in by_block.items() if b < block)
    assert report["cleanup"]["verified"] is True


def test_unavailable_environment_is_never_a_pass(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(lab_demo, "pg_bin_dir", lambda: None)
    report = lab_demo.run_fixture()
    assert not report["passed"]
    assert {r["outcome"] for r in report["records"]} == {"environment_unavailable"}
    assert all(r["outcome"] in NOT_PASSED for r in report["records"])
    assert report["environment"]["unavailable"]
    assert report["cleanup"]["verified"] is True
    assert "Result: NOT PASSED" in lab_demo.report_markdown(report)


def test_running_as_root_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(lab_demo.os, "geteuid", lambda: 0)
    report = lab_demo.run_fixture()
    assert not report["passed"]
    assert "root" in report["environment"]["unavailable"]
    assert {r["outcome"] for r in report["records"]} == {"environment_unavailable"}
