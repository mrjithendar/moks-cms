## D-424 Lab cost per successful verification: reconciled ledger, forecasts against a baseline, pre-approval panel (KAN-219, Phase 40, 2026-12-17)

- **Why.** Phase 40 of the Lab plan (KAN-188): help editors forecast time and spend before approving an experiment,
  from what verifications actually cost (failed attempts included), without double counting late or partial charges,
  without false zero estimates, and without any suggestion getting round the Phase 31 limits or the benchmark controls.
- **What existed.**
  - AI cost: `seo_llm_usage` (one row per LiteLLM-priced call, with `request_id`, `run_id`, model, tokens, `cost_usd`)
    and `src/lib/editorial/costs.ts` (D-394: per-article lineage cost, max of the run record and the ledger, failed
    runs included). The convention "tokens but `cost_usd` 0 = unknown price" is already used by the reports
    (`src/lib/reports/collect.ts`). Nothing deduplicates by request id; nothing knows a price date or an invoice.
  - Cloud spend (Phase 31, D-415, `src/lib/lab-cloud/spend.ts`): tenant budgets (per experiment, day, month),
    reservations with an estimate (an admin reviews one without), `lab_cloud_charge` billing lines stored once per line
    id, usage = max(estimate, charged) per reservation, hard limits. No invoice, no currency other than USD, no notion
    of a settled versus an estimated charge.
  - Run history (Phase 39, D-423): `lab_execution_outcome`, one row per run attempt with outcome and start/finish
    times; nothing links a run to an experiment, an article or a model.
  - Experiments (Phase 32, D-416): `lab_experiment` with the compiled specification (recipe, controls, matrix, repeat
    rounds, budget cap in USD), its Calendar item and sandbox account; approval binds the specification digest.
  - Tracing (Phase 26, D-410): `seo_stage_executions.cost_usd` per stage and attempt: the same LiteLLM spend as
    `seo_llm_usage`, so it is not added here (it would count twice).
  - Phase 35 is being built elsewhere; its interface is unknown.
- **Gaps.** No join of usage, billing, durations, retries and cleanup per run and article; no settled charges; no
  forecast or forecast error; no cost per successful verification; no equivalence of configurations; nothing shown
  before approval. Recorded here, built below.
- **Decision.**
  1. **Ledger** (`src/lib/lab-cost/ledger.ts`, pure). Three kinds kept apart: `forecast` (recorded forecasts only),
     `accrued_estimate` (LiteLLM calls, one per request id, and Phase 31 billing lines), `settled` (invoice lines).
     Every charge has a key (`llm:<request id>`, `cloud:<billing line id>`, `invoice:<invoice>:<line>`). Invoice lines
     are counted once per invoice and line id; several delayed partial lines for one key add up; until one is `final`
     the charge stays an estimate worth max(estimate, invoiced so far) (the Phase 31 rule); a final line makes the
     invoiced sum replace the estimate. Unknown stays unknown: a call with tokens and no price, a partial charge with no
     estimate, or lines in two currencies (no conversion is ever made). Each amount carries its currency and price
     date (call day, billing usage day or invoice price date). A known invoice is checked against its lines (complete,
     lines missing, lines exceed).
  2. **Units** (`units.ts`). A unit is one experiment (all its runs) or one run without an experiment; runs are
     attributed by `lab_cost_run_link` (experiment, article, configuration `recipe@version[/model]`, controls digest,
     the flow runs whose LiteLLM calls served it, cleanup seconds). Cost = every charge of its runs or experiment;
     duration = attempt runtimes + cleanup. Cost per successful verification = whole cost (failed attempts, retries
     and cleanup included) ÷ runs that passed; zero passes → "no successful run yet"; no charge at all, an unknown
     charge or two currencies → unknown, never 0. An experiment planned for a Calendar item attributes its runs to that
     article; a unit on two articles counts fully in each (as D-394).
  3. **Forecasts** (`forecast.ts`). History per configuration: finished units with a known cost, one currency. Baseline
     (interpretable): trailing ratio of the last 10 units' cost to their successes. Candidate: the same ratio with
     weights 0.5^(age/3 units). Interval: seeded bootstrap over the same units (10th–90th percentile), deterministic
     per configuration; unbounded above when over 10 % of resamples hold no success. Evaluation is time-separated: the
     newest 30 % are held out, and each is forecast only from units that finished before it started; MAE and MAPE of
     both are reported, per configuration and pooled. The candidate is used only after it beats the baseline on at
     least 3 held-out units. States: `new_configuration` (a new model or recipe version), `insufficient_history`
     (fewer than `LAB_COST_MIN_HISTORY`, default 5, units with a known cost), `no_successful_history`, `forecast`.
     Cloud part and duration per success are forecast the same way; a unit with no cloud billing line has an unknown
     cloud part (billing is late), not zero.
  4. **Pre-approval panel** (`panel.ts`). For an experiment: forecast per success and for its planned rounds
     (`repeats.independentRounds`) with interval and method; the Phase 31 budget still free for its tenant (min of the
     per-experiment limit and today's and this month's rest, via `tenantUsage`); cheaper configurations only from a
     reviewed group in `src/lib/lab-cost/equivalents.json` (empty by default) whose controls digest equals
     sha256(canonical JSON of the experiment's own controls) and whose every run recorded that digest. A suggestion is
     advice: it is marked over budget when its cloud upper bound exceeds what is free, and switching to it needs a new
     specification, approval and Phase 31 reservation, which refuses over-budget or over-hard-limit requests as always.
     Nothing in the panel reserves, approves, changes a specification or a limit. Manual review is flagged for every
     unknown (forecast, bound, cloud part, budget). `reservationEstimateUsd` is the cloud upper bound (null when
     unknown, so a reservation would wait for review).
  5. **Storage** (migration 0133): `lab_cost_run_link`, `lab_cost_invoice` (+ `_line`, unique per invoice and line),
     `lab_cost_forecast` (CHECKs: a known forecast has a number and a currency; an unknown one has no number).
  6. **Admin.** Lab settings page sections "Cost forecasts" (ledger totals by currency and kind, per-configuration
     forecasts and error against the baseline, per-article cost per success, invoice checks) and "Before approval"
     (panels of experiments in draft, waiting or ready for approval; Record forecast). Admin-only API:
     `GET /api/admin/lab/costs`, `GET /api/admin/lab/costs/experiments/:id[?config=]`,
     `POST /api/admin/lab/costs/experiments/:id/forecast`, `POST /api/admin/lab/costs/invoices`. Audit:
     `lab.cost.invoice.record` (notice), `lab.cost.forecast.record`. No metric or alert: the ticket asks for none.
  7. **Phase 35 seam.** `CostSource` (`store.ts`): another phase can add accrued lines without changing the ledger.
- **Not wired (requires manual configuration).** Nothing writes `lab_cost_run_link` yet: `linkRun` is the seam for the
  Lab Manager (as Phase 39's `recordOutcome`, also not wired). Invoices are recorded by an admin (or a billing export
  someone sets up) through the API; nothing fetches invoices from a provider. Until runs are linked, the ledger shows
  no run groups and every panel asks for manual review. Forecasting itself is off by default (`LAB_COST_FORECAST`).
  **Update 2026-12-18 (D-446):** wired. With `LAB_COST_FORECAST` on, every finished cloud experiment run, and every
  accepted recipe run whose evidence post carries the runner's document, is linked (`src/lib/lab/run-lifecycle.ts`).
- **Rollback.** The ticket's: leave or set `LAB_COST_FORECAST` off (the default): no forecast, interval or suggestion is
  shown; the panel shows the approved static estimate (the Phase 31 reservation's estimate, set at reservation or by
  an admin's review) and asks for manual review when there is none or the budget is unknown. The ledger stays
  readable. Schema rollback: `src/db/rollback/0133_lab_cost_forecast.down.sql` drops the four tables (export
  invoices first if still wanted); LiteLLM usage, budgets, reservations and billing lines are untouched.
- **Tests.** `tests/lab-cost-forecast.test.ts` (synthetic fixtures built in the file): migration up/down and CHECKs;
  reconciliation of partial and delayed invoice lines, replays and reordering, unknown estimates and two currencies;
  invoice checks; request-id deduplication and unpriced calls; cost per success with failed attempts, retries and
  cleanup; zero successes, a new model, insufficient history, no charges and running attempts never giving 0;
  deterministic intervals; candidate vs baseline MAE/MAPE on time-separated data and no look-ahead; panel budget fit,
  equivalence by controls digest, over-budget suggestions, the kill switch to static estimates; a real Phase 31
  `reserve` still refusing the panel's estimate over budget and above hard limits, with the experiment's specification
  unchanged and no reservation made by the panel; admin-only routes and cross-site refusal; the page rendering
  unknown as unknown.
