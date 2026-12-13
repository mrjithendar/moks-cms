## Draft article: Advantages of TypeScript over Python and Go (2026-11-04, owner request)

`content/blog/typescript-advantages-over-python-and-go.mdx`, `status: review`, written against jithendar.com `be1287a`. Nothing published or committed. No application code changed.

- **Files:** the article; `docs/knowledge-sharing/typescript-advantages/` (README with SEO metadata, FAQs, internal links, files used, validation, author checks; `examples/`; `verify_examples.py`).
- **Commands:** `verify_examples.py` passes 29 checks (identical output in TypeScript on Node 26.13.0, Python 3.15.2 with Pydantic 2.14.2 and Go 1.27.3; `tsc` 6.0.3 and mypy 2.4.1 `--strict` errors match the article; TypeScript route streams from a FastAPI service; all 12 code blocks match their sources). Front matter passes `collectionSchema("blog")`, editor round trip lossless, `links` test passes, 23 source URLs return 200. Lint, typecheck and build not run: no application code changed.
- **Open:** category `ai-engineering` is a placeholder; FAQs are in the README, not the article body; no Go article exists to link to.
