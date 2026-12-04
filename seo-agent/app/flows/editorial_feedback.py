"""editorial_feedback_flow (D-156): what calendar articles achieved → the topic model.

    outcomes (POST /editorial/feedback/training: the web app records every published calendar article's Search Console
              and GA4 numbers at 7, 28 and 56 days, once the synced data covers each window, and returns the articles
              with a 28-day window and the factors frozen when their topic was selected, with the owner's weights)
      → train   a logistic model over the ranking factors (app/seo_ml/topics.py), evaluated on held-out articles in time
                order against the owner's weights
      → store   (POST /editorial/feedback/model: stored; active only when it passed; a retrain that did not pass leaves
                no model active, so topics are scored with the weights)

No model call, no article is changed, nothing is published.
"""

from __future__ import annotations

import asyncio
import logging
from functools import partial
from typing import Any, ClassVar

from crewai.flow import listen, persist, start
from pydantic import Field, PrivateAttr

from .. import metrics
from ..runs import INSTANCE_ONLY
from ..seo_ml import topics
from ..state import RunState, _In
from .base import SeoFlow

log = logging.getLogger("seo_agent.flows.editorial_feedback")


class EditorialFeedbackInput(_In):
    actor: str | None = Field(default=None, max_length=200)


class EditorialFeedbackState(RunState):
    actor: str | None = None
    result: dict[str, Any] = Field(default_factory=dict)


@persist(INSTANCE_ONLY)
class EditorialFeedbackFlow(SeoFlow[EditorialFeedbackState]):
    FLOW: ClassVar[str] = "editorial_feedback_flow"
    _data: dict[str, Any] = PrivateAttr(default_factory=dict)
    _trained: dict[str, Any] = PrivateAttr(default_factory=dict)

    @start()
    async def outcomes(self) -> None:
        s = self.state
        async with self.step("outcomes") as rec:
            self._data = await self.retry(partial(self.deps.web.editorial_feedback_training, {"runId": s.id}))
            rec.detail.update({"tracked": self._data.get("tracked"), "added": self._data.get("added"), "measured": self._data.get("measured"), "training_rows": len(self._data.get("rows") or [])})

    @listen(outcomes)
    async def train(self) -> None:
        s = self.state
        async with self.step("train") as rec:
            rows = [r for r in self._data.get("rows") or [] if isinstance(r, dict)]
            factors = [str(f) for f in self._data.get("factors") or []]
            weights = dict(self._data.get("weights") or {})
            self._trained = await asyncio.to_thread(topics.train, rows, weights, factors)
            rec.detail.update({"status": self._trained["status"], "note": self._trained.get("note"), **{k: v for k, v in (self._trained.get("metrics") or {}).items() if k in ("n", "positives", "auc_model", "auc_weights", "ci_low", "ci_high")}})
            if self._trained["status"] != "trained":
                s.outcome = "collecting_data"
                log.info("Topic model not trained: %s", self._trained.get("note"), extra={"event": "feedback_collecting_data"})

    @listen(train)
    async def store(self) -> None:
        s = self.state
        async with self.step("store") as rec:
            t = self._trained
            base = {"tracked": self._data.get("tracked"), "measured_windows": self._data.get("measured"), "training_rows": len(self._data.get("rows") or []), "note": t.get("note")}
            if s.outcome == "collecting_data":
                s.result = {**base, "model": None}
                rec.detail.update(s.result)
                metrics.EDITORIAL_TOPIC_MODEL.labels(result="collecting_data").inc()
                return
            body = {"runId": s.id, "passed": bool(t["passed"]), "coefficients": t["coefficients"], "intercept": t["intercept"], "means": t["means"], "metrics": t["metrics"], "nSamples": t["nSamples"], "note": str(t.get("note") or "")[:1000]}
            r = await self.retry(partial(self.deps.web.editorial_feedback_model, body))
            s.outcome = "activated" if r.get("active") else "not_better"
            metrics.EDITORIAL_TOPIC_MODEL.labels(result=s.outcome).inc()
            s.result = {**base, "model": f"v{r.get('version')}", "active": bool(r.get("active")), "previous": r.get("previous"), "auc_model": t["metrics"].get("auc_model"), "auc_weights": t["metrics"].get("auc_weights")}
            rec.detail.update(s.result)
