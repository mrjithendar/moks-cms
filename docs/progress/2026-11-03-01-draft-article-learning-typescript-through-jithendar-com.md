## Draft article: Learning TypeScript through jithendar.com (2026-11-03, owner request)

`content/blog/learning-typescript-real-project-jithendar-com.mdx`, `status: review`, written against this repository at `dc249e8`. Nothing published or committed. No application code changed.

- **Files:** the article, `docs/knowledge-sharing/typescript-tutorial/` (README with SEO metadata, files used, validation, gaps; `verify_article.py`).
- **Commands:** `verify_article.py` passes (77 blocks; 36 TS/TSX examples compiled with TypeScript 6.0.3). `npm test` 425 passed in 42 files, after one fix: the editor round trip first failed on a paragraph starting with inline `<p>` code. `npm run typecheck` passes; `npm run lint` is clean. `build` not run: no application code changed, and the MDX compile was checked directly.
- **Open:** category is a `devops-sre` placeholder (no web-development category exists). Six implementation gaps are listed in the package README, including deprecated `React.FormEvent` in 7 files and the link checker not knowing `/python-practice`.
