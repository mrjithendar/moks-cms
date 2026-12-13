## Draft article: Python vs Go vs TypeScript (2026-11-03, owner request)

`content/blog/python-vs-go-vs-typescript.mdx`, `status: review`, written against roboshop-ai `c81e85a`, jithendar.com `f12f8cc`, moks `74a097d` and tools `387bd30`. Nothing published or committed. No application code changed.

- **Files:** the article; `docs/knowledge-sharing/python-vs-go-vs-typescript/` (README with SEO metadata, files used, validation and limitations; `verify_examples.py`).
- **Commands:** `verify_examples.py` passes (99 programs on CPython 3.11.9, Go 1.27.3 with `-race` and Node 26.13.0 match their `Output:` comments; 1 expected Go compile failure; pytest, `go test -race` and Vitest suites pass; `gofmt`/`go vet` clean; mypy `--strict`; `tsc` 6.0.3 and 7.0.2 strict with `erasableSyntaxOnly`; 10 project excerpts match their commits). RoboShop currency service `go test -race` 8/8. `npx vitest run`: 433 passed. Front matter validated against `articleFrontmatter`. Lint, typecheck and build not run: no application code changed.
- **Open:** category `ai-engineering` is a placeholder; Python examples not run on 3.12+; confirm Mermaid rendering is deployed (one diagram).
