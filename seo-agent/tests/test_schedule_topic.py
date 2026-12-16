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
    capacity: dict[str, Any] | None = None  # KAN-166: absent, as from a web app before it

    async def editorial_schedule_candidates(self, body: dict[str, Any]) -> dict[str, Any]:
        out = {"now": NOW, "topics": self.topics, "existingTitles": ["Terraform drift detection in CI pipelines"], "priorities": {"kubernetes": 80}, "maxPerRun": self.max_per_run, "weights": {}}
        if self.capacity is not None:
            out["capacity"] = self.capacity
        return out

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
    assert body["method"] == "weights-v2" and len(body["ranked"]) == 8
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


# --- Phase 06 (D-350): intelligent editorial scheduling ----------------------------------------------------------------


@dataclass
class CalendarWeb(ScheduleWeb):
    """A web app that keeps state between runs: a scheduled topic leaves the valid backlog, and each topic takes the
    next free slot (one a day), so a second run sees only what the first left waiting."""

    slots: int = 7
    calendar: dict[str, str] = field(default_factory=dict)  # candidate id → slot

    async def editorial_schedule_candidates(self, body: dict[str, Any]) -> dict[str, Any]:
        out = await super().editorial_schedule_candidates(body)
        out["topics"] = [t for t in self.topics if t["id"] not in self.calendar]
        return out

    async def editorial_schedule_commit(self, body: dict[str, Any]) -> dict[str, Any]:
        self.commits.append(body)
        assert len(body["selected"]) <= 5
        scheduled, no_slot = [], []
        for i in body["selected"]:
            assert i not in self.calendar, "a topic is never scheduled twice"
            if len(self.calendar) >= self.slots:
                no_slot.append({"candidateId": i, "reason": "No publication slot fits."})
                continue
            day = f"2026-12-{7 + len(self.calendar):02d}"
            self.calendar[i] = day
            scheduled.append({"candidateId": i, "calendarId": f"cal-{i[-2:]}", "targetDate": day, "targetTime": "09:00", "at": f"{day}T03:30:00Z"})
        return {"ranked": len(body["ranked"]), "scheduled": scheduled, "skipped": [], "noSlot": no_slot}


async def test_mandatory_seven_valid_topics_five_per_run_then_the_remaining_two_without_new_topics(llm: Any) -> None:
    """The Phase 06 brief's mandatory test: seven eligible valid topics, seven free slots, a limit of five a run. The
    first run schedules five; the next eligible run schedules the remaining two although nothing new was found."""
    topics = [valid(i, f"Distinct subject {i} alpha beta", scores={"audience_relevance": i / 10}) for i in range(1, 8)]
    web = CalendarWeb(topics=topics, max_per_run=5)
    c = memory_container(settings(), llm=llm, web=web)
    first = await run(c)
    assert first["outputs"]["result"]["scheduled"] == 5 and first["outputs"]["result"]["ranked"] == 7
    left = {x["candidateId"]: x["explanation"] for x in web.commits[0]["ranked"] if x["candidateId"] not in web.calendar}
    assert len(left) == 2 and all("Waiting: this run's limit of 5 topics was reached" in e for e in left.values())
    # The next run: no new topic was discovered (the same seven topics, five of them now on the calendar).
    second = await run(c)
    assert second["outputs"]["result"] == {"ranked": 2, "selected": 2, "scheduled": 2, "no_slot": 0, "skipped": 0}
    assert set(web.calendar) == {t["id"] for t in topics}
    assert len(set(web.calendar.values())) == 7  # no two topics share a slot
    third = await run(c)
    assert third["outputs"]["outcome"] == "nothing_valid"


async def test_an_unavailable_slot_leaves_the_topic_valid_for_a_later_run(llm: Any) -> None:
    topics = [valid(i, f"Distinct subject {i} alpha beta", scores={"audience_relevance": i / 10}) for i in range(1, 4)]
    web = CalendarWeb(topics=topics, slots=2)
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["outputs"]["result"]["scheduled"] == 2 and r["outputs"]["result"]["no_slot"] == 1


async def test_each_topic_gets_an_editorial_strategy_in_its_explanation_and_ranking() -> None:
    from datetime import UTC, datetime

    from app import topic_ranking as tr

    now = datetime(2026, 12, 6, 6, tzinfo=UTC)
    topics = [
        valid(1, "Kubernetes 1.36 deprecates in-tree volume plugins", timeSensitive=True),
        valid(2, "Terraform state locking with DynamoDB", overlapPath="/blog/terraform-state"),
        valid(3, "OpenTofu 1.9 released with provider iteration"),
        valid(4, "How to tune Prometheus remote write"),
        valid(5, "Argo CD sync waves and hooks deep dive"),
        valid(6, "Platform team charters that work"),
    ]
    ranked = {r.id: r for r in tr.rank(topics, now=now, existing_titles=["Argo CD sync waves for database migrations"])}
    got = {int(i[-2:]): r.strategy for i, r in ranked.items()}
    assert got == {1: "breaking_news", 2: "content_refresh", 3: "product_announcement", 4: "technical_tutorial", 5: "cluster_completion", 6: "evergreen"}
    assert "breaking news" in ranked[topics[0]["id"]].explanation
    assert ranked[topics[0]["id"]].payload()["strategy"] == "breaking_news"


async def test_the_phase_05_opportunity_score_counts_in_seo_opportunity() -> None:
    from datetime import UTC, datetime

    from app import topic_ranking as tr

    now = datetime(2026, 12, 6, 6, tzinfo=UTC)
    a, b = valid(1, "Distinct subject one alpha"), valid(2, "Distinct subject two beta", opportunity={"score": 0.9})
    ranked = {r.id: r for r in tr.rank([a, b], now=now)}
    assert ranked[a["id"]].factors["seo_opportunity"] is None
    assert ranked[b["id"]].factors["seo_opportunity"] == 0.9
    assert ranked[b["id"]].score > ranked[a["id"]].score and tr.METHOD == "weights-v2"


async def test_spread_categories_takes_one_per_category_first_then_fills_best_first() -> None:
    from datetime import UTC, datetime

    from app import topic_ranking as tr

    now = datetime(2026, 12, 6, 6, tzinfo=UTC)
    topics = [valid(i, f"Distinct subject {i} alpha beta", category="kubernetes" if i > 2 else "aws", scores={"audience_relevance": i / 10}) for i in range(1, 7)]
    ranked = tr.rank(topics, now=now)
    plain = [r.id for r in tr.select(ranked, 3)]
    spread = tr.select(ranked, 3, spread=True)
    assert plain == [topics[5]["id"], topics[4]["id"], topics[3]["id"]]  # all kubernetes
    assert [r.id for r in spread] == [topics[5]["id"], topics[4]["id"], topics[1]["id"]]  # best aws joins, rank order kept
    assert {r.category for r in spread} == {"kubernetes", "aws"}
    why = tr.waiting(ranked, spread, 3, spread=True)
    assert set(why) == {topics[0]["id"], topics[2]["id"], topics[3]["id"]} and all("one topic per category first" in w for w in why.values())
    assert tr.select(ranked, "all", spread=True) == ranked  # ALL is never capped or reordered


async def test_spread_categories_comes_from_the_web_app(llm: Any) -> None:
    topics = [valid(i, f"Distinct subject {i} alpha beta", category="kubernetes" if i > 1 else "aws", scores={"audience_relevance": i / 10}) for i in range(1, 4)]

    @dataclass
    class SpreadWeb(ScheduleWeb):
        async def editorial_schedule_candidates(self, body: dict[str, Any]) -> dict[str, Any]:
            return {**await super().editorial_schedule_candidates(body), "spreadCategories": True}

    web = SpreadWeb(topics=topics, max_per_run=2)
    await run(memory_container(settings(), llm=llm, web=web))
    assert set(web.commits[0]["selected"]) == {topics[2]["id"], topics[0]["id"]}


def test_the_backlog_is_reconsidered_after_discovery_without_new_topics_but_not_when_discovery_is_disabled() -> None:
    from app.workflows.catalogue import schedule_after_discovery

    # Nothing new found, nothing to validate, two valid topics waiting: scheduling starts.
    assert schedule_after_discovery({"outputs": {"outcome": "nothing_due", "result": {"valid_waiting": 2}}}) == {}
    # Topics waiting for validation: scheduling follows that run instead.
    assert schedule_after_discovery({"outputs": {"result": {"pending_validation": 3, "valid_waiting": 2}}}) is None
    # A disabled discovery run reports nothing waiting (find_content_topics_flow), so disabled automation stays off.
    assert schedule_after_discovery({"outputs": {"outcome": "disabled", "result": {}}}) is None


# KAN-166 (D-387): capacity from the web app bounds the run, and the run summary records it.
FULL_REVIEW = {
    "cap": 0,
    "free": 0,
    "limitedBy": "drafts",
    "reason": "Capacity: nothing can be scheduled now: 12 drafts are already open (0 waiting to be written, 0 being researched or written, 0 drafted with images or checks under way, 12 waiting for review), at or over your limit of 10.",
    "waiting": "Waiting: nothing can be scheduled now: 12 drafts are already open. It is considered again in the next run.",
    "room": {"owner": 5, "drafts": 0},
    "inputs": {"ownerCap": 5, "drafts": {"queued": 0, "research": 0, "drafting": 0, "review": 12}, "maxOpenDrafts": 10},
}


async def test_a_full_review_queue_schedules_nothing_and_the_run_says_why(llm: Any) -> None:
    topics = [valid(i, f"Distinct backlog subject {i} alpha beta") for i in range(1, 8)]  # a backlog of seven
    web = ScheduleWeb(topics=topics, capacity=FULL_REVIEW)
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "none_scheduled"
    body = web.commits[0]
    assert body["selected"] == []
    assert all(FULL_REVIEW["waiting"] in x["explanation"] for x in body["ranked"])
    cap = r["outputs"]["result"]["capacity"]
    assert cap["effective_cap"] == 0 and cap["limited_by"] == "drafts" and "waiting for review" in cap["reason"]
    assert cap["inputs"]["drafts"]["review"] == 12


async def test_all_valid_topics_is_bounded_by_capacity(llm: Any) -> None:
    topics = [valid(i, f"Distinct backlog subject {i} alpha beta", scores={"audience_relevance": i / 10}) for i in range(1, 10)]
    budget = {**FULL_REVIEW, "cap": 3, "free": 3, "limitedBy": "budget", "reason": "Capacity: up to 3 topics in this run, limited by the budget.", "waiting": "Waiting: up to 3 topics in this run. It is considered again in the next run."}
    web = ScheduleWeb(topics=topics, max_per_run="all", capacity=budget)
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert sum(len(c["selected"]) for c in web.commits) == 3
    assert r["outputs"]["result"]["capacity"]["effective_cap"] == 3 and r["outputs"]["result"]["capacity"]["limited_by"] == "budget"


async def test_without_capacity_the_owners_cap_alone_applies(llm: Any) -> None:
    web = ScheduleWeb(topics=[valid(i, f"Distinct backlog subject {i} alpha beta") for i in range(1, 4)], max_per_run=2)
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert len(web.commits[0]["selected"]) == 2 and "capacity" not in r["outputs"]["result"]
