## Phase 04 production readiness: release feeds without pre-releases, project feeds for starters (2026-12-15)

Production readiness review of topic discovery after #575: X searches and trend locations, DataForSEO seeds, GitHub
release source alternatives, content idea supply, the scheduling cap and empty Search Console gaps. Findings, owner
decisions with recommendations and the after-numbers measurement plan:
[docs/engineering/topic-discovery-yield.md](../engineering/topic-discovery-yield.md#production-readiness-review-2026-12-15-after-575).

What changed:

- A `github_releases` source may be any release feed. With an RSS or Atom body it skips titles naming a dev or
  pre-release version and names a bare version after the project in its link (`crewai 1.15.51`), as the GitHub API
  path already skips flagged pre-releases.
- Starter sources: Istio news, Prometheus blog, Argo project blog and PyPI release feeds (langchain, crewai, mcp,
  litellm) replace six GitHub API starters. Imported disabled; existing sources are not changed.
- docs/news/SOURCES.md and the user guide (Content sources) updated.

No live setting, threshold or provider limit changed. Discovery stays off (owner's decision).

Files: `seo-agent/app/news/feeds.py`, `seo-agent/tests/test_news_text.py`, `src/lib/news/starter-sources.ts`,
`src/lib/user-guide.ts`, `docs/news/SOURCES.md`, `docs/engineering/topic-discovery-yield.md`.

Commands and results: see the pull request (ruff, mypy, pytest, lint, typecheck, vitest, build).

Open issues: owner decisions 1 to 8 in the engineering note. The implementation tracker
(`docs/engineering/implementation-progress.md`) is not on master yet; Phase 04's entry is added once it is.

Manual steps: none required. Optional: import starter sources and enable the new feeds (owner decision 1).
