"""D-346 (Phase 08): content formats and the deterministic writing checks of draft_topic_flow (app/flows/writing.py)."""

from __future__ import annotations

import re

import pytest

from app.flows.writing import (
    CONCERNS,
    DEFAULT_FORMAT,
    WRITING_FORMATS,
    content_types_for,
    format_guide,
    format_tags,
    infer_format,
    issue_flags,
    support_text,
    writing_issues,
)
from app.skill_registry.package import TASK_KINDS
from tests.moks_cms import www


def codes(issues: list) -> list[str]:  # type: ignore[type-arg]
    return [i.code for i in issues]


def test_the_formats_are_the_ones_the_web_app_offers() -> None:
    """The Calendar's Format field (src/lib/editorial/writing.ts) and the writer must name the same formats."""
    ts = www("src/lib/editorial/writing.ts").read_text()
    keys = re.findall(r'\{ key: "([a-z_]+)", label: "([^"]+)"', ts)
    assert [k for k, _ in keys] == list(WRITING_FORMATS)
    assert {k: label for k, label in keys} == {k: f.label for k, f in WRITING_FORMATS.items()}
    assert len(WRITING_FORMATS) == 10


def test_every_format_names_known_concerns_and_skill_kinds() -> None:
    for f in WRITING_FORMATS.values():
        assert f.covers and set(f.covers) <= set(CONCERNS), f.key
        assert set(f.kinds) <= TASK_KINDS, f.key
        assert f.content_types and f.guide
    # Not one template: no two formats ask for the same concerns in the same order.
    # No two formats ask for the same parts, so no two read the same.
    assert len({f.covers for f in WRITING_FORMATS.values()}) == len(WRITING_FORMATS)


@pytest.mark.parametrize(
    ("brief", "expected"),
    [
        ({"title": "Argo CD vs Flux for multi-cluster GitOps"}, "comparison"),
        ({"title": "Fixing CrashLoopBackOff in Kubernetes"}, "troubleshooting"),
        ({"title": "Benchmarking vLLM on a single GPU"}, "benchmark"),
        ({"title": "How we cut our EKS bill: lessons learned"}, "case_study"),
        ({"title": "How to deploy Karpenter on EKS"}, "tutorial"),
        ({"title": "Kubernetes 1.32 is out: what changes for operators"}, "release"),
        ({"title": "Designing a multi-tenant RAG architecture"}, "architecture"),
        ({"title": "The Linux page cache explained"}, "deep_dive"),
        ({"title": "Why you should stop using latest tags"}, "opinion"),
        ({"title": "OpenTelemetry Collector pipelines", "kind": "news"}, "news_analysis"),
        ({"title": "Terraform state", "intent": "how-to"}, "tutorial"),
        ({"title": "Terraform state"}, DEFAULT_FORMAT),
        ({"title": "Terraform state", "supportingQueries": ["terraform state locking error"]}, "troubleshooting"),
    ],
)
def test_the_format_is_inferred_from_the_briefs_own_words(brief: dict, expected: str) -> None:  # type: ignore[type-arg]
    assert infer_format(brief) == (expected, "inferred")


def test_a_format_the_editor_set_wins_and_an_unknown_one_is_ignored() -> None:
    assert infer_format({"title": "Argo CD vs Flux", "format": "opinion"}) == ("opinion", "set")
    assert infer_format({"title": "Argo CD vs Flux", "format": "listicle"}) == ("comparison", "inferred")
    assert infer_format({"title": "Argo CD vs Flux", "format": ""}) == ("comparison", "inferred")


def test_format_tags_guides_and_content_types() -> None:
    assert format_tags("troubleshooting") == ("task:troubleshooting", "task:examples", "format:troubleshooting")
    assert format_tags("ghost") == format_tags(DEFAULT_FORMAT)
    guide = format_guide(WRITING_FORMATS["tutorial"])
    assert guide.startswith("Technical tutorial.") and "not a template" in guide and CONCERNS["prerequisites"] in guide
    assert content_types_for(WRITING_FORMATS["news_analysis"], ["analysis", "news", "tutorial"]) == ["news", "analysis", "tutorial"]
    assert content_types_for(WRITING_FORMATS["opinion"], ["tutorial"]) == ["tutorial"]


CLEAN = """Pods restart in a loop when the container exits right after it starts. The fix depends on why it exits.

## Find the exit reason

Run the describe command and read the last state.

```bash
kubectl describe pod web-0 -n shop
```

The `Last State` block names the reason and the exit code.

## Fix a missing environment variable

Set the variable in the Deployment and roll it out again.
"""


def test_a_plain_article_has_no_issues() -> None:
    assert writing_issues(CLEAN, support="", focus_keyword="CrashLoopBackOff") == []


def test_generic_intros_filler_and_marketing_are_found_and_sent_back_when_they_pile_up() -> None:
    body = "In today's fast-paced world, Kubernetes is everywhere.\n\n" + CLEAN.split("\n\n", 1)[1]
    issues = writing_issues(body)
    assert codes(issues) == ["generic_intro"] and issues[0].retry  # an opening like that always goes back
    few = CLEAN.replace("Set the variable", "It is worth noting that you should set the variable")
    (one,) = writing_issues(few)
    assert one.code == "filler" and not one.retry  # one phrase is a warning for the editor
    many = few + "\nThis seamless, cutting-edge, game-changer of a fix will revolutionize your cluster.\n"
    (lots,) = writing_issues(many)
    assert lots.code == "filler" and lots.retry and "seamless" in lots.message


def test_a_section_rewrite_has_no_introduction_to_judge() -> None:
    body = "In today's fast-paced world, restarts happen.\n\nRead the last state first."
    assert codes(writing_issues(body)) == ["generic_intro"]
    assert writing_issues(body, section=True) == []


def test_first_person_experience_needs_the_authors_notes_or_the_lab() -> None:
    body = "In my experience the restart loop is almost always configuration.\n\nI ran the command on a kind cluster."
    found = writing_issues(body)
    assert codes(found) == ["first_person", "first_person"] and all(i.retry and i.group == "evidence" for i in found)
    assert writing_issues(body, author_notes="I run kind locally and saw this twice.") == []
    # A lab recording covers "I ran", never claims about production or a team.
    (left,) = writing_issues(body, recorded=True)
    assert "In my experience" in left.claim
    (prod,) = writing_issues("We have run this in production for years.", recorded=True)
    assert prod.code == "first_person"


def test_numbers_need_a_source_and_production_claims_need_one_too() -> None:
    body = "The new scheduler is 3x faster. It cuts p99 latency to 40 ms. It saves 35% on compute. That is $1,200 a month."
    found = writing_issues(body)
    assert codes(found) == ["number"] * 4
    # One sentence with several numbers is one issue, quoted once.
    assert len(writing_issues("The scheduler is 3x faster and cuts p99 to 40 ms.")) == 1
    supported = "Release notes: scheduling throughput improved 3x; p99 40 ms in the upstream test; 35% fewer nodes; $1,200 per month."
    assert writing_issues(body, support=supported) == []
    assert codes(writing_issues("Karpenter is widely used in production by large companies.")) == ["production"]
    # Version numbers and plain counts are not claims.
    assert writing_issues("Kubernetes 1.32 adds 3 new fields to the Pod spec.") == []


def test_keyword_stuffing_is_found_but_natural_use_is_not() -> None:
    kw = "kubernetes autoscaling"
    stuffed = " ".join(["Kubernetes autoscaling helps. Use kubernetes autoscaling well."] * 4)
    (issue,) = writing_issues(stuffed, focus_keyword=kw)
    assert issue.code == "stuffing" and issue.retry and issue.group == "seo"
    natural = f"{CLEAN}\nKubernetes autoscaling adds pods when load rises.\n"
    assert writing_issues(natural, focus_keyword=kw) == []


def test_a_closing_section_is_flagged_only_when_it_restates_the_article() -> None:
    body = CLEAN + "\n## Summary\n\nNext, add a readiness probe so a slow start is not taken for a crash.\n"
    assert writing_issues(body) == []
    restating = CLEAN + "\n## Summary\n\nRun the describe command and read the last state. Set the variable in the Deployment and roll it out again.\n"
    assert "closing" in codes(writing_issues(restating))


def test_heading_structure_repeated_sentences_and_the_persons_own_text() -> None:
    body = "Intro line that is fine.\n\n## Setup\n\n#### Deep\n\nText.\n\n## Setup\n\nMore text here.\n"
    (h,) = writing_issues(body)
    assert h.code == "headings" and not h.retry and "H4 under an H2" in h.message and "used for 2 sections" in h.message
    twice = "The controller reconciles the desired state with the actual state every loop. " * 2
    assert codes(writing_issues(twice)) == ["repeated"]
    # Text the person wrote themselves (their current draft) is theirs: never an issue.
    mine = "In my experience the restart loop is configuration."
    assert writing_issues(mine, exempt=mine) == []


def test_issues_become_warning_flags_for_the_editor() -> None:
    flags = issue_flags(writing_issues("In my experience it is 5x faster."))
    assert {f["check"] for f in flags} == {"writing:first_person", "writing:number"}
    assert all(f["severity"] == "warning" for f in flags)
    assert {f["kind"] for f in flags} == {"author_confirm", "unsupported"}


def test_support_text_gathers_the_facts_and_the_evidence() -> None:
    research = {
        "summary": "S",
        "claims": [
            {"claim": "40 ms p99", "evidence": "p99 was 40 ms", "verified": True},
            {"claim": "77% of teams", "evidence": "a blog said so", "verified": False},
        ],
    }
    text = support_text(research, [{"command": "time run", "stdout": "real 0m1.2s", "stderr": ""}], "extra 9%")
    assert "p99 was 40 ms" in text and "real 0m1.2s" in text and "extra 9%" in text
    assert "77%" not in text  # an unverified claim is no source for a number
