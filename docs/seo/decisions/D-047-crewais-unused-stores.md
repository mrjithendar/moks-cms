## D-47 CrewAI's unused stores
**The lancedb half was replaced by D-91 (2026-11-17) and is back since D-103 (2026-11-26): LanceDB is overridden away again.** The chromadb half stands.

crewai 1.15 hard-requires chromadb and lancedb for memory features this service never enables (`memory=False`).
lancedb (with pyarrow, ~290 MB) is excluded with a uv override marker that never matches; a test asserts it isn't
installed. chromadb stays because crewai imports it at load. The production venv went from 761 to 469 MB.
