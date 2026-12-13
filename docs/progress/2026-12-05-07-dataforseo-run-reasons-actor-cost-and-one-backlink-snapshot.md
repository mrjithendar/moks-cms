## DataForSEO run reasons, actor, cost and one backlink snapshot a day (D-173, 2026-12-05)

- **Why.** Review of the first DataForSEO flow runs (Keyword volume and difficulty #1, Live Google ranks #1, Backlinks
  #1): two wrote 0 rows without saying why, Data sync named `seo-agent`, cost was hidden, and a second backlinks run
  stored a duplicate snapshot.
- **What changed.**
  - `seo-intel/dataforseo.ts`: keywords with nothing stale → `succeeded` + `up_to_date` note; Live Google ranks without
    tracked keywords → `skipped` + `no_tracked_keywords`; backlinks replaces the same UTC day's earlier snapshot.
  - `seo-agent/callbacks-v4.ts` (`runJob`): a manual job's actor is the flow run's actor; the answer carries `costUsd`.
  - `seo-agent/app/flows/jobs.py`: the log line says what paid API calls cost; a success with a note ends with the
    note's code as outcome (`up_to_date`, `no_data`).
  - `crewai/runs.ts`, CrewAI runs list and run page: the job's note under the run, "API $0.05" for a job's cost.
  - Data sync (`sync/page.tsx`, `SyncErrorCell.tsx`, `queries.ts`): notes in grey, cost under the request count.
  - Docs: `docs/seo/DATAFORSEO.md`, `docs/seo/DECISIONS.md` D-173; user guide (Data sync, Backlinks).
- **Manual steps.** None. The two identical snapshots of 2026-12-05 (03:26Z and 04:42Z) stay; the next run compares
  with the later one.
