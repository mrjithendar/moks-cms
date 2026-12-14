"""schedule_topic_flow (D-178): deterministic ranking of the valid topics, at most five claimed and given dates.

The web app (moks-cms src/lib/editorial/topic-flows.ts) holds the claims and the publishing settings; these tests drive
the flow against an in-memory web app and check what it sends."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from app.flows import CRON_FLOWS, FLOW_INFO, SPECS, check_kickoff
from app.main import memory_container
from tests.conftest import FakeWebApp, settings

NOW = "2026-12-06T06:00:00+00:00"


def valid(i: int, title: str, **kw: Any) -> dict[str, Any]:
    return {"id": f"00000000-0000-4000-8000-{i:012d}", "title": title, "originalTitle": title, "keywords": [], "category": "kubernetes", "allowed": True, "timeSensitive": False, "signals": {}, "sourceKinds": ["news"], "firstSeenAt": NOW, "lastSeenAt": NOW, "validationScore": 0.5, "scores": {"audience_relevance": 0.5}, "overlapPath": None, "vouched": False, "keywordMetrics": [], **kw}


@dataclass
class ScheduleWeb(FakeWebApp):
    topics: list[dict[str, Any]] = field(default_factory=list)
    max_per_run: int | str = 5
    taken_by_other_run: set[str] = field(default_factory=set)
    commits: list[dict[str, Any]] = field(default_factory=list)

    async def editorial_schedule_candidates(self, body: dict[str, Any]) -> dict[str, Any]:
        return {"now": NOW, "topics": self.topics, "existingTitles": ["Terraform drift detection in CI pipelines"], "priorities": {"kubernetes": 80}, "maxPerRun": self.max_per_run, "weights": {}}

    async def editorial_schedule_commit(self, body: dict[str, Any]) -> dict[str, Any]:
        self.commits.append(body)
        assert len(body["selected"]) <= 5  # the web app's cap per commit request
        got = [i for i in body["selected"] if i not in self.taken_by_other_run]
        return {
            "ranked": len(body["ranked"]),
            "scheduled": [{"candidateId": i, "calendarId": f"cal-{n}", "targetDate": "2026-12-07", "targetTime": "09:00", "at": "2026-12-07T03:30:00Z"} for n, i in enumerate(got)],
            "skipped": [{"candidateId": i, "reason": "Another run or a person is scheduling it."} for i in body["selected"] if i in self.taken_by_other_run],
            "noSlot": [],
        }


async def run(c: Any, inputs: dict[str, Any] | None = None) -> dict[str, Any]:
    r = await c.runner.kickoff("schedule_topic_flow", inputs or {}, triggered_by="manual")
    return await c.runner.wait(r["run_id"], 30)


def test_registered() -> None:
    assert "schedule_topic_flow" in SPECS and "schedule_topic_flow" in CRON_FLOWS
    check_kickoff("schedule_topic_flow", "cron")
    assert FLOW_INFO["schedule_topic_flow"]["label"] == "Schedule topics"


async def test_ranks_every_valid_topic_and_schedules_at_most_five(llm: Any) -> None:
    topics = [valid(i, f"Distinct subject {i} alpha beta", scores={"audience_relevance": i / 10}) for i in range(1, 9)]
    web = ScheduleWeb(topics=topics)
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "scheduled"
    body = web.commits[0]
    assert body["method"] == "weights-v1" and len(body["ranked"]) == 8
    assert len(body["selected"]) == 5
    # best first: higher audience relevance wins (everything else equal)
    assert body["selected"] == [t["id"] for t in sorted(topics, key=lambda t: -t["scores"]["audience_relevance"])][:5]
    assert all(x["explanation"].startswith("Rank ") for x in body["ranked"])
    assert r["outputs"]["result"] == {"ranked": 8, "selected": 5, "scheduled": 5, "no_slot": 0, "skipped": 0}
    assert r["outputs"]["calendar_ids"] == [f"cal-{n}" for n in range(5)] and r["outputs"]["topic_ids"] == body["selected"]


async def test_the_owner_can_lower_the_cap_and_disallowed_categories_wait(llm: Any) -> None:
    topics = [valid(1, "Kubernetes gateway api ingress", scores={"audience_relevance": 1.0}, allowed=False), valid(2, "Helm chart testing strategies"), valid(3, "Argo CD sync waves explained")]
    web = ScheduleWeb(topics=topics, max_per_run=1)
    await run(memory_container(settings(), llm=llm, web=web))
    body = web.commits[0]
    assert len(body["selected"]) == 1 and body["selected"][0] != topics[0]["id"]
    assert len(body["ranked"]) == 3  # every topic still gets its score and explanation


async def test_all_valid_topics_selects_every_allowed_one_and_commits_five_at_a_time(llm: Any) -> None:
    # D-189: Topic ranking → At most per run → All valid topics. The publishing settings (the web app) still decide slots.
    topics = [valid(i, f"Distinct subject {i} alpha beta", scores={"audience_relevance": i / 20}) for i in range(1, 13)]
    topics[0]["allowed"] = False
    web = ScheduleWeb(topics=topics, max_per_run="all")
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert [len(b["selected"]) for b in web.commits] == [5, 5, 1]
    assert len(web.commits[0]["ranked"]) == 12
    # Later requests carry their own topics' ranking, so their calendar entries keep a score and an explanation.
    for b in web.commits[1:]:
        assert [x["candidateId"] for x in b["ranked"]] == b["selected"]
        assert all(x["score"] > 0 and x["explanation"].startswith("Rank ") for x in b["ranked"])
    best_first = [t["id"] for t in sorted(topics[1:], key=lambda t: -t["scores"]["audience_relevance"])]
    assert [i for b in web.commits for i in b["selected"]] == best_first
    assert r["outputs"]["result"] == {"ranked": 12, "selected": 11, "scheduled": 11, "no_slot": 0, "skipped": 0}
    assert len(r["outputs"]["calendar_ids"]) == 11


async def test_a_topic_another_run_holds_is_skipped_not_scheduled_twice(llm: Any) -> None:
    topics = [valid(1, "Kubernetes gateway api ingress"), valid(2, "Helm chart testing strategies")]
    web = ScheduleWeb(topics=topics, taken_by_other_run={topics[0]["id"]})
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["outputs"]["result"]["scheduled"] == 1 and r["outputs"]["result"]["skipped"] == 1


async def test_nothing_valid(llm: Any) -> None:
    web = ScheduleWeb(topics=[])
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["outputs"]["outcome"] == "nothing_valid" and web.commits == []


async def test_a_person_schedules_one_topic(llm: Any) -> None:
    t = valid(1, "Kubernetes gateway api ingress")
    web = ScheduleWeb(topics=[t])
    r = await run(memory_container(settings(), llm=llm, web=web), {"candidate_ids": [t["id"]], "actor": "Jithendar"})
    assert r["outputs"]["result"]["scheduled"] == 1


def test_a_persons_topics_get_their_own_schedule_run_while_another_is_active() -> None:
    """KAN-117: one active run per flow + target. With target "site" a second person's valid topic got the first
    topic's run back (existing) and was never scheduled. Each topic set now has its own target; the web commit's
    advisory lock and claims keep concurrent runs apart. The cron run (no ids) keeps "site"."""
    a, b = "a" * 8 + "-0000-4000-8000-" + "0" * 12, "b" * 8 + "-0000-4000-8000-" + "0" * 12
    target = SPECS["schedule_topic_flow"].target
    assert target({}) == "site"
    assert target({"candidate_ids": [a]}) != target({"candidate_ids": [b]})
    assert target({"candidate_ids": [a, b]}) == target({"candidate_ids": [b, a]}) != "site"
