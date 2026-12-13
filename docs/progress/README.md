# Progress log — jithendar.com

One entry per file, so two pull requests never edit the same file. This folder replaces the running log in
`docs/PROGRESS.md` (split on 2026-12-13 by `scripts/split-docs.mjs`, text unchanged).

## Layout and naming

- `YYYY-MM-DD-NN-<slug>.md`: one entry. The date is the one in the entry's heading; `NN` orders the entries of one
  day, `01` being the first (the old log was newest first, the files are oldest first); `<slug>` is the title in
  lowercase words joined by `-` (60 characters at most).
- The file starts with the heading `## Title (D-NNN or PR context, YYYY-MM-DD, …)`, written as before, then the
  text: what changed, files touched, commands run and results, open issues, manual steps required (AGENTS.md A4).

## Adding an entry

1. Create `docs/progress/YYYY-MM-DD-NN-<slug>.md` with today's date and the next `NN` for that day in your branch
   (`01` if there is none). Two pull requests that pick the same `NN` still touch different files (the slugs
   differ); they then sort by slug, which is fine.
2. Do not edit `docs/PROGRESS.md`: it is only an index and lists no entries. CI (`scripts/check-doc-ids.mjs`) fails
   when an entry is added to it or a file name does not follow the pattern.

## Viewing them in order

- `ls docs/progress` (oldest first) or `ls -r docs/progress` (newest first, like the old log), or
- `npm run docs:index -- progress`: a table of date and title printed to stdout (nothing is written).
