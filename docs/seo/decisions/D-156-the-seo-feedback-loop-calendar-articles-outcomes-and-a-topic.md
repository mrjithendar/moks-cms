## D-156 The SEO feedback loop: calendar articles' outcomes, and a topic model that must beat the owner's weights (2026-12-04)

- **Why.** The brief asks for a loop that feeds published articles' search performance back into topic selection,
  with no fabricated SEO or ML data. D-151 left a slot for a trained topic model (`seo_topic_models`, "use the topic
  model") but nothing measured calendar articles or trained one.
- **Decision.**
  - **Outcomes** (migration 0071, `seo_topic_outcomes`, `lib/editorial/feedback.ts`): one row per published calendar
    article (not dropped, published time passed). It holds what was predicted when its topic was selected (the factor
    values, score, method and sources frozen in the calendar brief by D-151) and what it measured over three windows
    from the day after publication: days 1–7, 1–28 and 29–56. The numbers are Search Console clicks, impressions, CTR
    and position for every URL the article has had (`seo_url_map`), plus GA4 sessions, engaged sessions and key events
    when GA4 is connected. A window is recorded only when Search Console (and GA4, if connected) has synced its last
    day. Without Search Console nothing is recorded; there are no zeros for missing data.
  - **When.** The daily SEO `outcomes` job (with the recommendations' and drafts' outcomes), and the first step of
    every editorial_feedback_flow run.
  - **Topic model** (agent `app/seo_ml/topics.py`, flow `editorial_feedback_flow`, schedulable, no default schedule):
    - Logistic regression over the twelve frozen factors. The label is "more 28-day clicks than the median calendar
      article".
    - Evaluated with seo_ml's time-ordered expanding-window folds: held-out ROC AUC against the owner's weighted score
      on the same factors, with a bootstrap 95 % interval of the difference.
    - Stored through `POST /editorial/feedback/model`. It is active only when the interval's lower end is above 0 (the
      web app refuses a "passed" model without that). A retrain that does not pass leaves no model active, so topics
      fall back to the weights at once.
    - Audited `editorial.topic_model.activated` or `.stored`. Topic ranking uses the active model only when the owner
      switches it on (D-151).
  - **Results view** (`/admin/calendar/results`, a fourth calendar tab): every article's predicted score against its
    three windows, groups by discovery source and by category (mean 28-day clicks, impressions, position, predicted
    score), Spearman's rank correlation of predicted score and 28-day clicks, the sync dates, and every topic model
    with its held-out AUCs and result. "Measure and train now" starts the flow (`POST /api/admin/editorial/feedback/run`).
- **No preset numbers.** The label's threshold is the data's median; the evaluation constants are the learned
  priority's (ML.md 3.4: 4 folds, oldest 50 % first, 1,000 resamples, 95 %). There is no sample minimum: the model waits until every fold
  has both outcomes.
- **Not done.** Outcomes do not change scores directly (no per-source bonus). They reach selection only through the
  evaluated model, which the owner switches on.
