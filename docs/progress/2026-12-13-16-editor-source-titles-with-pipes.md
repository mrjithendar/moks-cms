## Editor sources: titles with "|" no longer break saving (2026-12-13)

- `src/lib/source-lines.ts` (moved out of `src/app/admin/posts/PostEditor.tsx`): a "Title | URL | Publisher" line is
  split at its first http(s):// part, so a title like "Releases | Kubernetes" stays whole. Before, its second part was
  read as the URL and saving refused the post with "sources.0.url: Invalid URL" (seen on
  blog/terraform-infrastructure-as-code-guide and blog/upgrade-k3s-1-37-checklist).
- Tests: `tests/source-lines.test.ts`.
- Manual steps: none; reopen the post after the release and save.
