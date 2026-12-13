## The lab's tools come from one list; a tool it lacks is a warning (D-158, 2026-12-04)

- **Why.** A Terraform calendar draft showed "Validation failed: the draft has 2 fact-check error(s)":
  `terraform version` and `terraform plan -help` exited 127 in the sandbox (`terraform: command not found`). The
  commands were right; the lab image had no terraform, and the writer had been told only "tools like …". This was
  also the first sign the lab now runs commands at all (after site #59).
- **What changed.** `seo-agent/app/data/lab_tools.toml` lists the lab's tools (version, URL per architecture, sha256).
  Dockerfile.lab installs from it with `app/execution/lab_tools.py` and refuses a download whose checksum does not
  match (kubectl and helm moved there; terraform 1.17.3 and OpenTofu 1.13.11 added; `CHECKPOINT_DISABLE=1`). CI's lab
  smoke test checks every listed tool and version. The writer is told exactly these commands and that the lab has no
  internet. In new_article_flow, exit 127 "X: command not found" and a lab pod that never answers are warnings
  ("Not verified: …"), not errors, and the run log names the missing tools.
- **Files.** `seo-agent/app/data/lab_tools.toml`, `seo-agent/app/execution/{lab_tools,lab}.py`,
  `seo-agent/app/flows/new_article.py`, `seo-agent/app/crews/editorial.py`, `seo-agent/Dockerfile.lab`,
  `seo-agent/tests/{test_lab_tools,test_drafting_and_lab}.py`, `scripts/changed-images.mjs`,
  `tests/changed-images.test.ts`, `.github/workflows/ci-moks-cms.yml`, `docs/seo/DECISIONS.md`.
- **Commands run.** `ruff check app tests`, `mypy app`: clean. `pytest` (full seo-agent suite with Postgres): 919
  passed, 4 skipped, 7 failed; the 7 are the LightGBM tests that cannot load `libomp` on the Mac (master too), none
  about the lab. `vitest run tests/changed-images.test.ts`: 5 passed. `lab_tools.py install` for amd64 and arm64 against the real downloads: all 8 checksums matched, each an
  ELF binary of the right architecture. The lab image build and its smoke test were not run locally (no Docker
  daemon); CI's image-lab job runs them.
- **Manual steps.** After merge: CI releases the lab image; deploy with `restart: crews` so the agent and run pods
  tell the writer about the new tools. The failed Terraform draft's two errors are false: clear them or generate it
  again.
- **To add a tool later.** One `[tools.<name>]` table in `lab_tools.toml` with the sha256 from the project's published
  checksums, then merge.
