## Mermaid diagrams in articles (2026-11-03, owner request)

A ```` ```mermaid ```` fence in a post or page now shows as a diagram. Uncommitted, not deployed.

- **How:** the server still sends the Shiki-highlighted source, labelled "Mermaid" (readers without JavaScript and crawlers get the text). In the browser, `MermaidBlock` loads the `mermaid` library with a dynamic import, so only pages with a diagram download it, and draws the SVG with a "Show source" toggle. It follows the site's light/dark theme. `securityLevel: "strict"` sanitises labels and disables click handlers. If the source does not parse, the code block stays as it is.
- **New dependency:** `mermaid` 12.2.0, pinned. Justification: no existing dependency draws diagrams. Rendering on the server instead (`rehype-mermaid`) would need a headless browser in the image and in CI.
- **Files:** `src/components/MermaidBlock.tsx` (new), `src/components/CodeBlock.tsx` (routes `mermaid` fences), `src/app/globals.css` (`.mermaid-diagram`), `src/lib/code-languages.ts` (label), `tests/features.test.tsx` (server output for a mermaid fence), `package.json`, `package-lock.json`.
- **Commands:** `typecheck` passes, `lint` clean, `build` succeeds. `npm test`: 427 passed, 2 failed with 30 s timeouts. The 4 test files that timed out across runs (`api-keys`, `article-route`, `responsive-content`, `setup-action`) pass when run alone (17/17). Both diagrams in `learning-terraform-real-project-tools-repository.mdx` rendered in headless Chrome with Mermaid 12.2.0 and these settings, with no `<script>` in the SVG.
- **Not verified:** a real article page in a browser (no local database here).
- **Open:** the admin editor's preview (`/api/admin/preview` → `src/lib/mdx/html.ts`, an HTML string, not React) still shows the highlighted source, not the diagram.
