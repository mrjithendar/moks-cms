## D-52 Phases 1–5 in one commit
The service's modules depend on each other (`main.py` wires graphs, crew, index and ask together), so Phases 1–5 landed
in one commit (`d0aeea7`) that builds and passes tests. Phase 6 (deploy/CI/observability) and Phase 7 (docs) are
separate commits.
