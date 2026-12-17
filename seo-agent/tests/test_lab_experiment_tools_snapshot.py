"""The CMS experiment planner's copy of the Lab tool catalogue matches lab_tools.toml (KAN-211, D-416)."""

import json
import pathlib
import tomllib

ROOT = pathlib.Path(__file__).resolve().parents[2]


def test_snapshot_matches_lab_tools_toml() -> None:
    data = tomllib.loads((ROOT / "seo-agent/app/data/lab_tools.toml").read_text())
    snap = json.loads((ROOT / "src/lib/lab-experiments/lab-tools.snapshot.json").read_text())
    assert snap["baseCommands"] == sorted(data["base_commands"]), "run: python3 scripts/lab-tools-snapshot.py"
    assert snap["tools"] == {name: spec["version"] for name, spec in sorted(data["tools"].items())}, "run: python3 scripts/lab-tools-snapshot.py"
