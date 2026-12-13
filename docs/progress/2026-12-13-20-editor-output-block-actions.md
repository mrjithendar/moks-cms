## Editor actions on command output blocks (D-206, KAN-47, 2026-12-13)

- `src/lib/editorial/output-blocks.ts`: the agent's output-block rules in TypeScript (blocks, commands, matching,
  recording ids, the recorded fence).
- `src/lib/editorial/output-actions.ts` and POST `/api/admin/posts/{id}/output-blocks`: Insert recorded output, Record
  now (agent lab via `labRun` in `src/lib/seo-agent/client.ts`), Remove block. They save at the loaded version, then
  mark that block's output errors fixed.
- `src/app/admin/posts/[id]/OutputBlocks.tsx`: the Command output blocks panel in the post editor (admins).
- User guide: Editorial automation.
- Tests: `tests/output-blocks.test.ts`.
- Manual steps: none.
