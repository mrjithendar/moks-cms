## Git article images only when it has none (D-226, 2026-12-13)

- `src/lib/editorial/draft-images.ts`: `planImages` `onlyWhenNone` + `newCover` for `git_import` drafts; settle replaces the file's cover.
- `src/lib/editorial/git-import.ts`: a re-push puts the generated cover back.
- Tests: `tests/editorial-git-import.test.ts`.
