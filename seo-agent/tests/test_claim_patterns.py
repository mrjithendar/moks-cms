"""The claim patterns of the writing check and the web app's claim-to-evidence check agree (Phase 11, D-355).

tests/fixtures/claim_patterns.json is read by this test and by moks-cms tests/quality-claims.test.ts: a change to a
pattern in seo-agent/app/flows/writing.py or src/lib/editorial/quality/claims.ts fails whichever side was not changed.
"""

import json
import pathlib

from app.flows.writing import FIRST_PERSON, NUMBER_CLAIMS, PRODUCTION
from app.quantities import quantity_claim

CASES = json.loads((pathlib.Path(__file__).parent / "fixtures" / "claim_patterns.json").read_text())["cases"]


def test_the_shared_claim_patterns_match_the_fixture() -> None:
    assert len(CASES) >= 10
    for case in CASES:
        text = case["text"]
        assert bool(FIRST_PERSON.search(text)) is case["first_person"], text
        assert bool(PRODUCTION.search(text)) is case["production"], text
        assert bool(NUMBER_CLAIMS.search(text)) is case["number"], text
        assert quantity_claim(text) is case["quantity"], text  # KAN-164
