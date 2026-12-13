## D-79 Related articles: an A/B by id parity; link ranking only uses an active model
The public block shows the model's list on even article ids while the model is `experiment_running`, measured with a
consent-gated `related_click` GA4 event. Internal-link candidate ranking uses the model's score (25 % blend) only when
the model is active or forced, so an unvalidated experiment can't change draft links; the v2 link limits stay in the
planner. GA4 page-pair data is fetched outside `GA4_REPORTS`, so a property that rejects the pair can't fail the sync or
"Test connection".
