## Draft article: Python vs TypeScript (2026-11-03, owner request)

`content/blog/python-vs-typescript.mdx`, `status: review`, written against jithendar.com `dc249e8`, moks `ef6908a` and roboshop-ai `c81e85a`. Nothing published or committed. No application code changed.

- **Files:** the article; `public/images/python-vs-typescript/typescript-python-architecture.svg`; `docs/knowledge-sharing/python-vs-typescript/` (README with SEO metadata, files used, sources, validation and limitations; `verify_examples.py`).
- **Commands:** `verify_examples.py` passes (44 example groups run on CPython 3.11.9 and Node 26.13.0 and match their `Output:` comments; mypy; `tsc` 6.0.3 and 7.0.2, strict, with and without `noUncheckedIndexedAccess`; 9 project excerpts match their commits). `npx vitest run`: 428 passed, 1 `article-route` timeout under load that passes alone (8/8). Lint, typecheck and build not run: no application code changed.
- **Open:** category `ai-engineering` is a placeholder. Python examples were not run on 3.12+ (only 3.11 is installed here). `/python-practice` is linked as an absolute URL because the link checker does not know the route.
