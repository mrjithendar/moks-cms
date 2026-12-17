#!/usr/bin/env python3
"""Write src/lib/lab-experiments/lab-tools.snapshot.json from seo-agent/app/data/lab_tools.toml (KAN-211, D-416).

The CMS experiment planner reads the snapshot to tell an approved, pinned Lab tool (Phase 21, D-407) from a missing one.
seo-agent/tests/test_lab_experiment_tools_snapshot.py fails when the two differ.
"""

import json
import pathlib
import tomllib

ROOT = pathlib.Path(__file__).resolve().parent.parent
ABOUT = (
    "Snapshot of seo-agent/app/data/lab_tools.toml (Phase 21's pinned, approved Lab tool catalogue). The CMS cannot read the agent's "
    "files at run time, so the experiment planner reads this copy; seo-agent/tests/test_lab_experiment_tools_snapshot.py fails when "
    "they differ. Regenerate: python3 scripts/lab-tools-snapshot.py."
)


def snapshot() -> dict:
    data = tomllib.loads((ROOT / "seo-agent/app/data/lab_tools.toml").read_text())
    return {
        "about": ABOUT,
        "source": "seo-agent/app/data/lab_tools.toml",
        "baseCommands": sorted(data["base_commands"]),
        "tools": {name: spec["version"] for name, spec in sorted(data["tools"].items())},
    }


if __name__ == "__main__":
    (ROOT / "src/lib/lab-experiments/lab-tools.snapshot.json").write_text(json.dumps(snapshot(), indent=2) + "\n")
