## Content audit, Batch 1 (2026-11-01, owner request)

**What changed** (uncommitted, nothing published)
- `docs/CONTENT_AUDIT.md`: inventory, plan, SEO fields, redirects, open questions and validation.
- Rewrote `content/blog/deploy-roboshop-ai-amazon-eks.mdx` and `content/blog/roboshop-ai-microservices.mdx` (which absorbs `-architecture`), both `status: review`.
- Replaced `content/projects/jithendar-com.mdx` with `content/projects/nextjs-site-on-kubernetes.mdx`, matching the live slug.
- New diagrams `roboshop-ai-eks-services.svg` and `roboshop-ai-eks-delivery.svg`, with `.mmd` sources and two functions in `build_diagrams.py`.
- `tests/pages-media.test.ts`: title assertion follows the new article title.

**Commands → result**: `npm test` 394 passed / 1 failed (`article-route` future-post: fixture date 2026-11-01 has passed; unrelated, fails CI until moved); lint, typecheck and production build pass. Full table in `docs/CONTENT_AUDIT.md` section 10.

**Open**: live posts are in PostgreSQL, so approved drafts must be applied in the editor (audit section 6). Owner decisions are in audit section 7. Batches 2 and 3 wait for editorial review.
