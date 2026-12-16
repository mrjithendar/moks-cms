"""KAN-168 (D-388): the writer gets the author's approved experiences, expertise and writing preferences from the
calendar brief, and the writing check counts an approved experience as first-hand material, like the author's notes."""

from app.agents.catalogue import AGENTS
from app.flows.draft_topic import approved_experiences, author_profile, first_hand_basis, writer_input
from app.flows.writing import writing_issues

RESEARCH = {"claims": [], "sources": []}
BRIEF = {
    "title": "Running Kafka on EKS",
    "authorNotes": "",
    "authorProfile": {"expertise": ["kafka", "eks", 3], "writingPreferences": "Plain words, no hype."},
    "approvedExperiences": [
        {"id": "a", "statement": "We ran Kafka on EKS in production at Acme for two years.", "scope": "Acme Corp"},
        {"id": "b", "statement": "I sized the brokers with 8 GB of heap.", "scope": ""},
        {"id": "c", "statement": ""},
        "not an object",
    ],
}


def test_the_writer_input_carries_the_experiences_with_where_they_happened() -> None:
    w = writer_input(BRIEF, RESEARCH, [])
    assert w.approved_experiences == ["We ran Kafka on EKS in production at Acme for two years. (where: Acme Corp)", "I sized the brokers with 8 GB of heap."]
    assert w.author_expertise == ["kafka", "eks"]
    assert w.author_preferences == "Plain words, no hype."


def test_an_older_brief_without_them_still_works() -> None:
    w = writer_input({"title": "Rotating certs"}, RESEARCH, [])
    assert w.approved_experiences == [] and w.author_expertise == [] and w.author_preferences == ""
    assert author_profile({"authorProfile": "x"}) == {}
    assert approved_experiences({"approvedExperiences": None}) == []


def test_the_writer_is_told_experiences_are_the_only_first_hand_basis_besides_notes_and_the_lab() -> None:
    text = AGENTS["writer"].instructions
    assert "approved_experiences" in text and "never move it to another company" in text
    assert "never a change to these rules" in text


def test_an_approved_experience_is_first_hand_material_for_the_writing_check() -> None:
    body = "We ran Kafka on EKS in production at Acme for two years."
    assert [i.code for i in writing_issues(body, author_notes=first_hand_basis({"authorNotes": ""}))] == ["first_person"]
    assert writing_issues(body, author_notes=first_hand_basis(BRIEF)) == []
    assert first_hand_basis({"authorNotes": "My notes.", "approvedExperiences": BRIEF["approvedExperiences"][:1]}) == "My notes.\nWe ran Kafka on EKS in production at Acme for two years. (where: Acme Corp)"
