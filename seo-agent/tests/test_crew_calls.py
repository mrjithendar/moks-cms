"""What a crew agent sends and keeps (2026-11-29 review): tools run instead of being imagined, the conversation keeps
its turns, technical text survives redaction, a code example is not read as the reviewer's wrapper, a new article can be
approved, and invented figures are counted."""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest

from app.crews.common import _turns
from app.crews.editorial import split_review
from app.crews.report import check_numbers
from app.llm import CallSpec, FakeLlm, MemorySpendStore, UsageLedger
from app.llm_gateway import Gateway, GatewayLlm
from app.main import memory_container
from app.runs import RunError
from app.services import review
from app.tools import data_block, redact
from tests.conftest import FakeWebApp, settings
from tests.test_crews import BRIEF, DOC_URL, crew_with, final_json, scripted

DRAFT = "22222222-2222-4222-8222-222222222222"


async def test_a_tool_agent_cannot_write_its_own_tool_result(llm: FakeLlm, web: FakeWebApp) -> None:
    web.docs[DOC_URL] = "<p>cert-manager renews certificates before they expire.</p>"
    invented = f'Thought: I need the docs.\nAction: fetch_allowlisted_docs\nAction Input: {{"input": "{DOC_URL}"}}\nObservation: the page could not be fetched\nThought: I now know the final answer\nFinal Answer: nothing could be fetched'
    llm.queue("crew", invented, *scripted(final_json([DOC_URL])))
    r = await crew_with(llm, web).run(BRIEF)
    assert r.status == "completed" and ("fetch_docs", DOC_URL) in web.calls and r.fetched_sources == [DOC_URL]
    first, second = llm.calls[0], llm.calls[1]
    assert first.stop == ["\nObservation:"] and first.turns == []
    roles = [role for role, _ in second.turns]
    assert roles == ["user", "assistant", "user"]
    assert "could not be fetched" not in second.turns[1][1]  # the invented part is gone
    assert second.turns[2][1].startswith("Observation:") and "renews certificates" in second.turns[2][1]
    assert "renews certificates" in second.user  # the flattened text the run history records


def test_turns_alternate_and_end_on_the_user() -> None:
    assert _turns("one question") == [] and _turns([{"role": "system", "content": "s"}, {"role": "user", "content": "q"}]) == []
    got = _turns([{"role": "user", "content": "q"}, {"role": "assistant", "content": "Action: x\nObservation: 1"}, {"role": "user", "content": "now answer"}, {"role": "assistant", "content": "Thought: hm"}])
    assert got == [("user", "q"), ("assistant", "Action: x"), ("user", "Observation: 1\n\nnow answer"), ("assistant", "Thought: hm"), ("user", "Continue.")]


async def test_gateway_sends_turns_and_stop_and_drops_a_refused_stop() -> None:
    bodies: list[dict[str, Any]] = []

    def handler(req: httpx.Request) -> httpx.Response:
        body = json.loads(req.content)
        bodies.append(body)
        if "stop" in body and len(bodies) == 2:
            return httpx.Response(400, json={"error": {"message": "Unsupported parameter: 'stop' is not supported with this model.", "type": "invalid_request_error"}})
        return httpx.Response(200, json={"choices": [{"message": {"content": "ok"}, "finish_reason": "stop"}], "usage": {"prompt_tokens": 1, "completion_tokens": 1}})

    gw = GatewayLlm(Gateway("http://litellm.test:4000/v1", "sk-k"), UsageLedger(MemorySpendStore()), client=httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    spec = CallSpec("m", "crew", "v1", ["sys"], "flat", turns=[("user", "q"), ("assistant", "a"), ("user", "o")], stop=["\nObservation:"])
    await gw.text(spec)
    assert [m["role"] for m in bodies[0]["messages"]] == ["system", "user", "assistant", "user"] and bodies[0]["stop"] == ["\nObservation:"]
    text, _ = await gw.text(spec)
    assert text == "ok" and "stop" in bodies[1] and "stop" not in bodies[2]


async def test_a_tool_agents_conversation_is_cached_up_to_its_last_turn() -> None:
    bodies: list[dict[str, Any]] = []

    def handler(req: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(req.content))
        return httpx.Response(200, json={"choices": [{"message": {"content": "ok"}, "finish_reason": "stop"}], "usage": {"prompt_tokens": 1, "completion_tokens": 1}})

    gw = GatewayLlm(Gateway("http://litellm.test:4000/v1", "sk-k"), UsageLedger(MemorySpendStore()), client=httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    turns = [("user", "task"), ("assistant", "Thought: search"), ("user", "Observation: found")]
    await gw.text(CallSpec("m", "crew", "v1", ["sys"], "flat", turns=turns, stop=["\nObservation:"], cache_conversation=True))
    msgs = bodies[0]["messages"]
    assert msgs[-1]["content"] == [{"type": "text", "text": "Observation: found", "cache_control": {"type": "ephemeral"}}]
    assert [m["content"] for m in msgs[1:-1]] == ["task", "Thought: search"]  # earlier turns as sent before: the prefix matches
    assert json.dumps(bodies[0]).count("cache_control") == 2  # the system prompt's and this one (Anthropic allows 4)

    await gw.text(CallSpec("m", "crew", "v1", ["sys"], "the task", stop=["\nObservation:"], cache_conversation=True))
    assert bodies[1]["messages"][-1]["content"][0]["cache_control"] == {"type": "ephemeral"}  # an agent's first call too
    await gw.text(CallSpec("m", "draft", "v1", ["sys"], "one question"))
    assert bodies[2]["messages"][-1]["content"] == "one question"  # a one-off call writes no cache it would never read


async def test_tool_agents_ask_for_the_conversation_cache(llm: FakeLlm, web: FakeWebApp) -> None:
    web.docs[DOC_URL] = "<p>cert-manager renews certificates before they expire.</p>"
    llm.queue("crew", *scripted(final_json([DOC_URL])))
    await crew_with(llm, web).run(BRIEF)
    assert llm.calls and all(c.cache_conversation == bool(c.stop) for c in llm.calls)
    assert any(c.cache_conversation for c in llm.calls)


@pytest.mark.parametrize("text", [
    "uses: actions/checkout@v4.2.2", "go install golang.org/x/vuln/cmd/govulncheck@v1.1.3", "git@github.com:org/repo.git",
    "ssh deploy@10.0.0.5", "systemctl status getty@tty1.service", "email: you@example.com", "admin@kubernetes.example",
])
def test_redaction_leaves_technical_text_as_written(text: str) -> None:
    assert redact(text) == text


def test_redaction_still_removes_addresses_without_joining_lines() -> None:
    assert redact("write to jane.doe@corp.co.uk.") == "write to [email]."
    assert redact("Contact bob@corp.io: today") == "Contact [email]: today"
    block = data_block("b", {"yaml": "acme:\n  email: ops@corp.io\n  server: https://acme.invalid"})
    assert "email: [email]\\n  server:" in block


ARTICLE_WITH_EXAMPLE = "Intro.\n\n## Pull request template\n\nPut this in the repository:\n\n```markdown\n## What changed\n```\n\n## Verify\n\nOpen a pull request."


def test_a_markdown_example_is_not_the_reviewers_wrapper() -> None:
    body, _ = split_review(ARTICLE_WITH_EXAMPLE + "\n\nneeds_fact_check: none")
    assert body == ARTICLE_WITH_EXAMPLE
    assert split_review("Here is the corrected article:\n\n```mdx\n## A\n\nText.\n```")[0] == "## A\n\nText."


@pytest.mark.parametrize("kind,ok", [("new_article", True), ("optimize", False)])
async def test_only_a_new_article_is_approved_without_a_change_list(kind: str, ok: bool, llm: FakeLlm) -> None:
    web = FakeWebApp()
    web.draft_kind = kind
    c = memory_container(settings(), llm=llm, web=web)
    if ok:
        web.approvals["a1"] = {"draft": DRAFT, "accepted": [], "used": False}
        started = await review.decide(c.runner, web, DRAFT, "approve", approval_id="a1", accepted_change_ids=[])
        run = await c.runner.wait(started["run_id"])
        assert run["flow_name"] == "publish_flow" and run["status"] == "succeeded", run.get("error")
        assert ("publish", (DRAFT, "a1")) in web.calls
    else:
        with pytest.raises(RunError, match="accepted_change_ids"):
            await review.decide(c.runner, web, DRAFT, "approve", approval_id="a1", accepted_change_ids=[])


@pytest.mark.parametrize("narrative", ["Clicks fell to ~999.", "A -250% swing.", "Errors=5000 this week."])
def test_invented_figures_are_counted(narrative: str) -> None:
    out = check_numbers(narrative, [{"label": "clicks", "value": "10"}])
    assert out["checked"] >= 1 and not out["ok"]
