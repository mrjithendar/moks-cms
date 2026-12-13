## D-57 Flow persistence and locks in the one Postgres
`PgFlowPersistence` (a CrewAI `FlowPersistence`) writes each step's state into the run's `seo_flow_runs` row through a
2-connection sync pool (CrewAI calls `save_state` synchronously). Never SQLite: classes use `@persist(INSTANCE_ONLY)`, a
backend that raises, and each instance gets the Postgres one; a test asserts no `.db` file appears. One active run per
flow + target: partial unique index + a session advisory lock on a dedicated connection for the run's lifetime (v1 D-02
avoided advisory locks because a *shared* pool may unlock on another connection; a dedicated connection doesn't have that
problem, and PgBouncer session mode keeps one server connection per client connection). Runs are not resumed after a
crash: they're failed on start-up and rerun from the beginning (idempotent steps), as the brief specifies.
