## Topic discovery refresh after seed changes (2026-12-07)

- Saving a changed DataForSEO seed list queues one refresh on the next eligible discovery run. Reordering seeds,
  changing case or adding duplicates does not queue a refresh. The refresh still requires a configured interval,
  credentials, available budget, and elapsed retry backoff. An older run cannot consume a newer pending edit.
- Discovery run details now include reasons and next due times for skipped sources when available. Topic
  Discovery settings, the user guide and the CrewAI diagram describe the timing.
- Verification: all 43 focused web tests and 20 runner tests passed. Type checking and lint passed, with six lint
  warnings in unchanged lines. The full web suite was interrupted after the concurrent verification attempts
  exceeded available resources. The isolated production build compiled successfully and was killed during its
  TypeScript phase with exit 137. No deployment or live source run was performed.
