## D-120 crewconfig bundle format 3: a crew is one file, fewer folders (owner request 2026-12-01)

- **Why.** Format 2 (D-101) had 42 folders for about 100 files: a folder per collection holding one file, a folder per
  skill holding one `SKILL.md`, and a crew spread over three folders (Editorial: 10 files). A 1,241-line
  `manifest.json` carried an inventory, a dependency graph and a SHA-256 per file and item, all derivable from the
  files; every hand edit had to refresh it. Code flows were mostly a read-only input schema, and every item repeated
  its defaults (`model: null`, `tags: []`, `enabled: true`). The owner reviewed the plan and chose "format 3 layout is
  best".
- **What.** `crews/<key>.yaml` holds the crew with its `agents` and `tasks` inline (backstory and instructions as
  block text; code tasks keep their read-only `contract`, `variables`, `output_editable`; the read-only `code` block
  last). `flows/<key>.yaml` holds only flows defined here (spec, content); the code flows' editable fields are one
  list, `builtin-flows.yaml`. `skills/<name>.md`. `categories.yaml`, `schedules.yaml`, `sources.yaml` (only when there
  are sources) at the root. `reference.yaml`, read-only: tools, guardrails, and each code flow's start, crews and
  inputs. `schemas/` has one schema per file kind. Values equal to their zod default are left out and filled back in
  when read. The manifest keeps kind, format, min_format, generator, exported_at, source, app, checksum, counts and
  unsupported.
- **Only the file layer changed.** `src/lib/crewai/bundle/files.ts` folds agents and tasks into their crew's file and
  unfolds them when reading; model.ts keeps its kinds, so plans, checksums, drift, verification and rollback are as
  in format 2, and a format 2 folder of the same configuration plans `unchanged`.
- **Reading.** The importer reads formats 1, 2 and 3; the layout is the manifest's format, or, without a manifest, 2
  when a path only format 2 has is present. In a format 3 folder a format 2 file is an error that names where its
  content goes, and a code flow in `flows/` is an error (it is an entry of `builtin-flows.yaml`). A crew file is one
  unit: an error in one of its agents or tasks keeps the whole crew out.
- **Drift and conflicts without file checksums.** Drift was already the database's baseline (`crewai_config_syncs`),
  and repository saves already check the base commit and each file's blob; the manifest's per-file checksums only
  produced "stale checksum" warnings. A format 2 manifest's checksums are still checked when present.
- **Converting.** An export always writes format 3. Write to Git over a format 2 folder writes format 3 and removes
  every format 2 file in the same commit or pull request. A save in the repository editor on a format 2 folder
  converts the whole folder with the edit (its configuration exactly, from Git, not from the site), and says so in
  the commit message, so a folder is never half one format. Files that are not part of the bundle are kept.
- **Migration.** After this is released, run AI & SEO → Configuration → Write to Git once, in pull request mode,
  without prune. The site repository's `scripts/crewconfig.py` reads both formats (its own PR).
- **Not changed.** What a bundle may change, the import's policies, prune rules and the agent's checks.
