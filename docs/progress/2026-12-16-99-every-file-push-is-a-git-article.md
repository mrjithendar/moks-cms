## Every draft sent as a file counts as a Git article (D-371, 2026-12-16)

- jithendar.com's content workflow sends articles only through PUT by-path; an unchanged push of a draft with no
  calendar item now parks it as a Git article too, so every draft the workflow sends shows under Source = GitHub.
- POST /api/v1/posts, the MCP tools and the admin do not use that endpoint and are not marked git.
- Tests: `tests/editorial-git-parked.test.ts` (parked once with nothing written or started; a crew draft keeps its item).
