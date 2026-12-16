"""The topic model of the SEO feedback loop (D-156, moks-cms docs/seo/DECISIONS.md), trained by editorial_feedback_flow.

A logistic regression over the twelve topic-ranking factors (D-151; each 0..1, frozen in the calendar brief when the
topic was selected, so nothing measured after publication leaks in). It predicts whether a calendar article got more
Search Console clicks in its first 28 days than the median calendar article of the training data: the threshold is
the data's own median, not a chosen number. A missing factor takes the training mean, as the web app's `modelScore`
does when it scores a topic with the stored coefficients. scikit-learn's defaults (L2, C = 1) regularise the fit.

Evaluation: the priority model's time-ordered expanding-window cross-validation (priority.time_folds). On every held-out
block, ROC AUC of the model's probability against ROC AUC of the owner's weighted score on the same frozen factors (the
web app's weightedScore; an article the weights cannot score ranks last, as it would in selection), and a bootstrap
confidence interval of the mean difference. The model passes only when the interval's lower end is above 0; only a
model that passes is activated, and topic ranking uses it only when the owner switches it on.

Until there are MIN_OUTCOMES measured articles and every training prefix and every held-out block contain both
outcomes, the run reports "collecting data" and nothing is stored.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

import numpy as np

from .priority import BOOTSTRAP, CI_LEVEL, CV_FOLDS, MIN_TRAIN_SHARE, time_folds

# D-368: the fewest measured articles a model may learn from (the priority model's floor), so a handful of articles never
# turns into a "learned" ranking. The web app refuses a passing model with fewer (feedback.ts MIN_TOPIC_OUTCOMES).
MIN_OUTCOMES = 50


def labels(rows: Sequence[Mapping[str, Any]]) -> tuple[np.ndarray, float]:
    clicks = np.asarray([float(r.get("clicks28") or 0.0) for r in rows])
    median = float(np.median(clicks)) if len(clicks) else 0.0
    return (clicks > median).astype(int), median


def weighted(factors: Mapping[str, float | None], weights: Mapping[str, float | None]) -> float:
    """The owner's weighted mean (D-151 weightedScore); -1 when no factor has both a value and a weight."""
    used = [k for k, v in factors.items() if v is not None and (weights.get(k) or 0) > 0]
    total = sum(float(weights[k] or 0) for k in used)
    return sum(float(factors[k] or 0) * float(weights[k] or 0) for k in used) / total if total > 0 else -1.0


def _means(rows: Sequence[Mapping[str, Any]], keys: Sequence[str]) -> dict[str, float]:
    out = {}
    for k in keys:
        vals = [float(v) for r in rows if (v := (r.get("factors") or {}).get(k)) is not None]
        out[k] = float(np.mean(vals)) if vals else 0.5
    return out


def _matrix(rows: Sequence[Mapping[str, Any]], keys: Sequence[str], means: Mapping[str, float]) -> np.ndarray:
    return np.asarray([[float(v) if (v := (r.get("factors") or {}).get(k)) is not None else means[k] for k in keys] for r in rows], dtype=float)


def _fit(rows: Sequence[Mapping[str, Any]], y: np.ndarray, keys: Sequence[str]) -> tuple[Any, dict[str, float]]:
    from sklearn.linear_model import LogisticRegression

    means = _means(rows, keys)
    return LogisticRegression(max_iter=1000).fit(_matrix(rows, keys, means), y), means


def _auc(y: np.ndarray, s: np.ndarray) -> float:
    from sklearn.metrics import roc_auc_score

    return float(roc_auc_score(y, s))


def _both(y: np.ndarray) -> bool:
    return len(y) > 0 and 0 < int(y.sum()) < len(y)


def bootstrap_ci(blocks: list[tuple[np.ndarray, np.ndarray, np.ndarray]], seed: int = 7, b: int = BOOTSTRAP, level: float = CI_LEVEL) -> tuple[float, float]:
    """blocks: (model scores, weights scores, labels) per held-out block. CI of the mean over blocks of AUC(model) −
    AUC(weights), resampling each block's rows with replacement (a resample with one outcome only is left out)."""
    rng = np.random.default_rng(seed)
    diffs: list[float] = []
    for _ in range(b):
        d, used = 0.0, 0
        for m, w, y in blocks:
            idx = rng.integers(0, len(y), len(y))
            if not _both(y[idx]):
                continue
            d += _auc(y[idx], m[idx]) - _auc(y[idx], w[idx])
            used += 1
        if used:
            diffs.append(d / used)
    if not diffs:
        return float("nan"), float("nan")
    lo, hi = np.quantile(np.asarray(diffs), [(1 - level) / 2, 1 - (1 - level) / 2])
    return float(lo), float(hi)


def train(rows: Sequence[Mapping[str, Any]], weights: Mapping[str, float | None], factors: Sequence[str], seed: int = 7) -> dict[str, Any]:
    """rows: the web app's training rows, oldest first ({publishedAt, factors, clicks28, ...})."""
    rows = sorted(rows, key=lambda r: str(r.get("publishedAt") or ""))
    n = len(rows)
    y, median = labels(rows)
    base = {"n": n, "positives": int(y.sum()), "median_clicks28": median}
    keys = [k for k in factors if any((r.get("factors") or {}).get(k) is not None for r in rows)]
    if not keys:
        return {"status": "collecting_data", "metrics": base, "note": "collecting data: no article has a factor value yet"}
    if n < MIN_OUTCOMES:
        return {"status": "collecting_data", "metrics": {**base, "needed": MIN_OUTCOMES}, "note": f"collecting data: {n} measured articles of the {MIN_OUTCOMES} a model needs"}
    folds = time_folds(n) if n else []
    ready = bool(folds) and all(_both(y[:s]) and _both(y[s:e]) for s, e in folds)
    if not ready:
        return {"status": "collecting_data", "metrics": base, "note": f"collecting data: {n} measured articles ({int(y.sum())} above the median); every one of the {CV_FOLDS} time-ordered folds needs both outcomes to train and to test"}
    blocks: list[tuple[np.ndarray, np.ndarray, np.ndarray]] = []
    auc_m: list[float] = []
    auc_w: list[float] = []
    for s, e in folds:
        tr, te = rows[:s], rows[s:e]
        model, means = _fit(tr, y[:s], keys)
        m = model.predict_proba(_matrix(te, keys, means))[:, 1]
        w = np.asarray([weighted(r.get("factors") or {}, weights) for r in te], dtype=float)
        yt = y[s:e]
        blocks.append((m, w, yt))
        auc_m.append(_auc(yt, m))
        auc_w.append(_auc(yt, w))
    lo, hi = bootstrap_ci(blocks, seed=seed)
    model, means = _fit(rows, y, keys)
    passed = bool(np.isfinite(lo) and lo > 0)
    diff = float(np.mean(auc_m)) - float(np.mean(auc_w))
    metrics = {
        **base,
        "auc_model": round(float(np.mean(auc_m)), 4),
        "auc_weights": round(float(np.mean(auc_w)), 4),
        "auc_diff": round(diff, 4),
        "ci_low": round(lo, 4) if np.isfinite(lo) else None,
        "ci_high": round(hi, 4) if np.isfinite(hi) else None,
        "ci_level": CI_LEVEL,
        "folds": len(folds),
        "first_train_share": MIN_TRAIN_SHARE,
        "bootstrap": BOOTSTRAP,
        "factors_used": len(keys),
    }
    level = int(CI_LEVEL * 100)
    note = (
        f"passed: held-out AUC {metrics['auc_model']:.3f} against {metrics['auc_weights']:.3f} for the weights ({level} % CI of the difference {lo:+.3f}…{hi:+.3f})"
        if passed
        else f"not better than the weights: held-out AUC {metrics['auc_model']:.3f} against {metrics['auc_weights']:.3f} ({level} % CI of the difference {lo:+.3f}…{hi:+.3f} is not above 0)"
    )
    return {
        "status": "trained",
        "passed": passed,
        "coefficients": {k: round(float(c), 6) for k, c in zip(keys, model.coef_[0], strict=True)},
        "intercept": round(float(model.intercept_[0]), 6),
        "means": {k: round(v, 6) for k, v in means.items()},
        "metrics": metrics,
        "nSamples": n,
        "note": note,
    }
