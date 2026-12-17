## Lab cost per successful verification and forecasts before approval (D-424, KAN-219, Phase 40, 2026-12-17)

- New tables `lab_cost_run_link`, `lab_cost_invoice`, `lab_cost_invoice_line` and `lab_cost_forecast` in migration
  0133, rollback `src/db/rollback/0133_lab_cost_forecast.down.sql`; Drizzle definitions at the end of
  `src/db/schema.ts`.
- `src/lib/lab-cost/`: `config.ts` (`LAB_COST_FORECAST` off by default), `ledger.ts` (LiteLLM request dedup, unknown
  prices, reconciliation of accrued and settled charges, invoice checks), `units.ts` (cost and duration per run group
  and article, cost per successful verification), `forecast.ts` (baseline, candidate, seeded interval, time-separated
  evaluation), `panel.ts` (pre-approval panel, equivalence groups), `equivalents.json` (empty), `store.ts` (ledger
  from the database, Phase 31 budget and static estimate, record invoice, link run seam, record forecast, overview).
- Admin API `GET /api/admin/lab/costs`, `GET /api/admin/lab/costs/experiments/:id`,
  `POST /api/admin/lab/costs/experiments/:id/forecast`, `POST /api/admin/lab/costs/invoices`; Lab settings page
  sections "Cost forecasts" and "Before approval" (`lab-cost.tsx`, `LabCostActions.tsx`); audit `lab.cost.*`. User
  guide (Lab entry), `.env.example`.
- Tests: `tests/lab-cost-forecast.test.ts` (synthetic fixtures).
- Off and not wired: `LAB_COST_FORECAST` unset; nothing links Lab runs to experiments and configurations yet (`linkRun`
  is the Lab Manager seam); invoices are recorded through the API only. Requires manual configuration before real use.
