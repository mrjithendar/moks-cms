## D-26 Budget: hard cap from the environment, estimated before each call
`SEO_LLM_MONTHLY_BUDGET_USD` (default $15 when unset since v5; $10 before) is a ceiling the settings can lower but not raise. Before every
synchronous call and every batch, an upper-bound estimate (input characters / 3.5, full `max_tokens`) is checked
against month-to-date spend plus batch reservations; when it would cross the cap, nothing is sent, the draft records
"Paused", the weekly job reports `skipped/budget` and every `/admin/seo` page shows a banner. Prices are first-party
list prices (Sonnet 5.5 $2/$10, Haiku 5.5 $0.10/$0.50 per MTok; cache reads 0.1×, writes 1.25×; batches −50 %),
overridable with `SEO_LLM_PRICES_JSON`. Unknown models are priced at the most expensive known rate.
