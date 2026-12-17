"""scripts/build-alerts.py --compare (KAN-165). Run: python3 -m unittest discover -s scripts/tests -v"""
from __future__ import annotations

import copy
import importlib.util
import sys
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "build-alerts.py"
spec = importlib.util.spec_from_file_location("build_alerts", SCRIPT)
assert spec and spec.loader
ba = importlib.util.module_from_spec(spec)
sys.modules["build_alerts"] = ba
spec.loader.exec_module(ba)


def rule(name: str, expr: str = "up == 0", severity: str = "warning") -> dict:
    return {"alert": name, "expr": expr, "for": "5m", "labels": {"severity": severity}, "annotations": {"summary": name}}


OURS = [
    {"name": "jithendar-com-seo-agent", "interval": "1m", "rules": [rule("A"), rule("EditorialEmergencyModeNotNormal")]},
    {"name": "jithendar-com-news", "rules": [rule("N")]},
]


def cluster(groups: list[dict]) -> dict:
    # The cluster file also holds groups this repository does not generate; those are never compared.
    return {"groups": [{"name": "kubernetes", "rules": [rule("NodeDown")]}, *copy.deepcopy(groups)]}


class CompareTest(unittest.TestCase):
    def test_identical_groups_match(self) -> None:
        self.assertEqual(ba.compare(OURS, cluster(OURS)), [])

    def test_missing_rule_is_named(self) -> None:
        theirs = cluster(OURS)
        theirs["groups"][1]["rules"] = theirs["groups"][1]["rules"][:1]
        self.assertEqual(
            ba.compare(OURS, theirs),
            ["jithendar-com-seo-agent/EditorialEmergencyModeNotNormal: missing in the cluster file"],
        )

    def test_changed_rule_names_the_fields(self) -> None:
        theirs = cluster(OURS)
        theirs["groups"][2]["rules"][0]["labels"]["severity"] = "critical"
        theirs["groups"][2]["rules"][0]["expr"] = "up == 1"
        self.assertEqual(ba.compare(OURS, theirs), ["jithendar-com-news/N: differs (expr, labels)"])

    def test_extra_rule_and_missing_group(self) -> None:
        theirs = cluster(OURS[:1])
        theirs["groups"][1]["rules"].append(rule("Old"))
        self.assertEqual(
            ba.compare(OURS, theirs),
            [
                "jithendar-com-seo-agent/Old: in the cluster file but no longer generated",
                "group jithendar-com-news: missing in the cluster file",
            ],
        )

    def test_order_and_interval(self) -> None:
        theirs = cluster(OURS)
        theirs["groups"][1]["rules"].reverse()
        theirs["groups"][1]["interval"] = "30s"
        self.assertEqual(
            ba.compare(OURS, theirs),
            [
                "group jithendar-com-seo-agent: same rules in a different order",
                "group jithendar-com-seo-agent: interval '1m' here, '30s' there",
            ],
        )

    def test_empty_cluster_file(self) -> None:
        self.assertEqual(len(ba.compare(OURS, None)), 2)


class CommittedFileTest(unittest.TestCase):
    def test_generated_file_compares_clean_with_itself(self) -> None:
        try:
            import yaml
        except ImportError:  # pragma: no cover - CI installs PyYAML for build-alerts --check
            self.skipTest("PyYAML not installed")
        groups = ba.load()
        self.assertEqual(ba.compare(groups, yaml.safe_load(ba.OUT.read_text())), [])
        names = [r["alert"] for g in groups for r in g["rules"] if "alert" in r]
        self.assertIn("EditorialEmergencyModeNotNormal", names)
        # KAN-207 (D-412): the SLO recording rules and alerts are in the handoff file too.
        self.assertIn("AgentSloFlowSuccessFastBurn", names)
        self.assertTrue(any(r.get("record") == "slo:sli_error:ratio_rate6h" for g in groups for r in g["rules"]))


class RecordingRulesTest(unittest.TestCase):
    """KAN-207: recording rules are accepted, checked and compared by record name and labels."""

    def record(self, name: str, slo: str, expr: str = "vector(1)") -> dict:
        return {"record": name, "expr": expr, "labels": {"slo": slo}}

    def test_a_recording_rule_passes_the_structural_check(self) -> None:
        groups = [{"name": "g", "rules": [self.record("slo:x", "a"), self.record("slo:x", "b"), rule("A")]}]
        self.assertEqual(ba.check(groups), [])

    def test_a_recording_rule_with_alert_fields_or_no_expr_is_refused(self) -> None:
        bad = {"record": "slo:x", "expr": "", "for": "5m"}
        self.assertEqual(len(ba.check([{"name": "g", "rules": [bad]}])), 2)

    def test_recording_rules_of_one_name_are_compared_per_label_set(self) -> None:
        ours = [{"name": "g", "rules": [self.record("slo:x", "a"), self.record("slo:x", "b")]}]
        theirs = {"groups": [{"name": "g", "rules": [self.record("slo:x", "a"), self.record("slo:x", "b", "vector(2)")]}]}
        self.assertEqual(ba.compare(ours, theirs), ["g/slo:x{slo=b}: differs (expr)"])


if __name__ == "__main__":
    unittest.main()
