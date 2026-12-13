## Draft article: Learning Python through real projects (2026-11-03, owner request)

`content/blog/python-tutorial-beginners-real-projects.mdx`, `status: review`, written against moks `ef6908a` and roboshop-ai `c81e85a`. Nothing published or committed. No application code changed.

- **Files:** the article, `docs/knowledge-sharing/python-tutorial/` (README with SEO metadata, files used, validation, gaps; `verify_article.py`).
- **Commands:** `verify_article.py` passes (29 verbatim excerpts, 45 example outputs matched, Python 3.11.9). MOKS tests for the quoted code: 51 passed on a throwaway PostgreSQL. `content`, `editor-workflow` and `links` tests pass alone, after two fixes: an indented code line under a list item broke the editor round trip, and `/python-practice` is now plain text because the link checker does not know the route. Full `npm test` had one 30 s timeout in a different unrelated test on each of three runs, while another session was editing `CodeBlock.tsx` and `package.json`. `lint`, `typecheck` and `build` not run: no application code changed.
- **Open:** category is a `devops-sre` placeholder; tracebacks not checked on Python 3.12; gaps listed in the package README.
