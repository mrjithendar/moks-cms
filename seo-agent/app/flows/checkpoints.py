"""Stage checkpoints (KAN-177, D-391): what lets a failed calendar item resume from its failed stage.

A research run that ends with a complete brief records it as the item's research checkpoint: (lineage
`calendar:<item id>`, stage `research`, the hash of the research inputs) → the stored brief's id. The web app keeps
them (table seo_flow_checkpoints, moks-cms migration 0114; src/lib/editorial/checkpoints.ts) and only for a brief it
stored as complete.

"Resume from failed stage" in the Calendar (a person's action, admin only, audited) starts content_research_agent_flow
with `resume: true`. That run computes the hash of its inputs as they are now and asks the web app for a checkpoint with
exactly that hash. Found (and the brief still complete): the run skips gathering and the researcher, so it makes no
model call and spends nothing, and draft_topic_flow follows with the stored brief as usual. Not found, or the inputs
changed since the checkpoint (the brief was edited, other feedback or notes, Lab research switched): a normal research
run. A run without `resume` (Generate draft, Improve) never looks a checkpoint up.

The hash is deterministic code, never a model's verdict: canonical JSON (sorted keys, no whitespace) of the calendar
brief as served to the researcher, without the keys that are no research input (VOLATILE_BRIEF_KEYS), plus the person's
feedback and notes, whether Lab research is on, and HASH_VERSION, which is raised whenever what the researcher is given
changes shape, so old checkpoints stop matching instead of being reused for different work.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping
from typing import Any

HASH_VERSION = 1
RESEARCH_STAGE = "research"
# Keys of the calendar brief that are no input of the research: the reviewer's comments (an Improve's request travels
# as feedback or notes, which are hashed), image plans, the drafting-later flag; and what the flows drop before using
# the brief (the current draft, example articles, the style guide).
VOLATILE_BRIEF_KEYS = frozenset({"reviewComments", "images", "writingDeferred", "currentDraft", "examples", "styleGuide"})
# What the web app answers when it reuses nothing (src/lib/editorial/checkpoints.ts REUSE_REASONS).
REASONS = frozenset({"no_checkpoint", "inputs_changed", "brief_not_complete", "unavailable"})


def lineage(calendar_id: str) -> str:
    return f"calendar:{calendar_id}"


def research_inputs_hash(brief: Mapping[str, Any], feedback: str | None, notes: str | None, *, lab_research: bool) -> str:
    payload = {
        "v": HASH_VERSION,
        "stage": RESEARCH_STAGE,
        "brief": {k: v for k, v in brief.items() if k not in VOLATILE_BRIEF_KEYS},
        "feedback": (feedback or "").strip() or None,
        "notes": (notes or "").strip() or None,
        "lab_research": bool(lab_research),
    }
    text = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False, default=str)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()
