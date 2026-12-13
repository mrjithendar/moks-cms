# AGENTS.md — jithendar.com publishing platform

Standing context and rules for every agent run in the `moks-cms` repository (called `jithendar.com` until 2026-11-14).
Run phase prompts one at a time; stop after each phase report.

## A1. Role

Act as a senior engineer covering Next.js, technical SEO, AI workflow automation, and Kubernetes DevSecOps. Optimize for correctness, maintainability, and verifiable results over volume of change.

## A2. Project

**https://jithendar.com** is (1) the engineering portfolio of Jithendar Dharmapuri and (2) a specialist technology publication covering AI engineering, AI agents/MCP/LLMOps/MLOps, AWS and cloud, Kubernetes and cloud native, DevOps/SRE/platform engineering, infrastructure as code, and cybersecurity.

### Verified state (Phase 1 audit, 2026-10-27)

The site is a **greenfield** Next.js app at the root of its own repository (until 2026-11-18 in `services/www/`)
(`github.com/moks-tech/moks-cms`, formerly `moks-tech/jithendar.com`, default branch `master`; moved out of the `roboshop-ai`
monorepo on 2026-10-29). The repository root also holds `scripts/`. CI runs on GitHub-hosted runners
(the self-hosted `runner/` setup was removed on 2026-11-26). Since 2026-11-16 the site itself (content, `site.json`, `config/`), its
cluster manifests (`kubernetes/`) and every deploy and cluster script live in `moks-tech/jithendar.com`: this
repository tests the code and pushes images, and applies no manifests (since D-167 a release sets the workloads in
namespace `jithendar` that run its images to the new digests, a rolling update). The previous
self-hosted WordPress (Helm chart `minikube/wordpress`, namespace `jithendar`) was
hijacked on 2026-10-27 and removed by the owner; **no WordPress data is migrated**.
See `docs/SEO_AUDIT.md`.

| Layer | Decided / verified | Notes |
|---|---|---|
| Frontend | Next.js 16 App Router, React 19, TypeScript 5.9, Tailwind CSS 4 | Scaffolded in Phase 2; `output: standalone` |
| Content | Git-based MDX in a site folder (jithendar.com: its own repository, `moks-tech/jithendar.com`; tests: `tests/fixtures/site`), linked or copied to `content/` here by `npm run site` (`scripts/use-site.mjs`, `SITE_DIR`); Zod-validated | See `docs/CONTENT_MODEL.md` and `sites/README.md`; read only through `getPublishedContent()`. Site identity and config (`site.json`, `config/`) live in the same folder: edit them there, never in `site/`. Tests that check site identity expect the fixture's (a snapshot of jithendar.com's) |
| Host | Single server `46.224.38.14` running Minikube profile `mk4` | Shared with RoboShop AI, Argo CD, Grafana, Loki, JFrog |
| Ingress | **Traefik + cert-manager (Let's Encrypt)** — not Cloudflare Tunnel | Owner decision 2026-10-27 |
| TLS | Wildcard cert on the Istio gateway (miniKube `deploy/minikube/istio/edge`, DNS-01) | Formerly Traefik's `TLSStore default`, and before that the WordPress chart — see AUD-003 |
| Deploy | **Not from this repository** (owner decision 2026-11-16): `moks-tech/jithendar.com` ships its files in a content image (`content.yml`: build, push, restart) and deploys the app from its `kubernetes/`, which names the moks-cms image tag (`deploy-kubernetes.yml`). Someone who buys moks-cms creates a site repository the same way. Site identity and config are read at run time (`src/config/site-files.ts`), never compiled in: do not import site files statically | CI here tests and pushes images **only when a pull request is merged** (tags `pr-<number>` + `latest`; no `push` triggers, owner decision 2026-11-12) and tells no site about them (owner decision 2026-11-18). Since 2026-12-04 (D-167, replacing D-165's restart of the whole namespace) job `rollout` then sets the workloads in namespace `jithendar` that run the website or crews image to the new `:latest` digest, a rolling update; the rest are not touched. See `docs/DEPLOYMENT.md` |
| CI | GitHub Actions on GitHub-hosted runners (`ubuntu-24.04-arm`; image builds once per architecture, `ubuntu-24.04-arm` for linux/arm64 and `ubuntu-24.04` for linux/amd64, joined under one tag); images on GitHub's container registry (`ghcr.io/mrjithendar`: `moks-cms`, the web app, from `Dockerfile`, and `moks-cms-runner`, the SEO agent, from `seo-agent/Dockerfile`, each built only when its own code changed, D-117; the practice executor, its sandboxes and catalog come from `moks-tech/practice-programming`; jithendar.com's `jithendar-com-content` is pushed from its repository) | `ci-moks-cms.yml`. No AWS: the ECR Terraform (`infra/`, `infra.yml`) was removed once nothing used it |
| Automation / DB / AI | n8n, PostgreSQL, OpenAI API | n8n absent; a RoboShop Postgres exists in `roboshop-ai` ns — do not share it |
| Observability | Prometheus, Grafana, Loki, OTel collector, Jaeger | Present for RoboShop |

**Defaults:**
- Production origin: `https://jithendar.com` (no trailing slash, HTTPS, apex canonical; `www` redirects to apex).
- Site language `en`. Editorial timezone `Asia/Kolkata`. Store/emit timestamps as ISO 8601 with offset; compare in UTC.
- Publication name `Jithendar.com` — **confirm with owner before use in News sitemap/JSON-LD**.
- Primary author slug: `jithendar-dharmapuri`.
- Node.js ≥ 24 (`engines` in `package.json`). On the owner's Mac use `export PATH=/opt/homebrew/bin:$PATH` (Node 26); `/usr/local/bin/node` is v20.
- Commands (run inside this folder): `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`.

### Shared-repo boundaries

Workloads outside namespace `jithendar` (and the `roboshop-ai` repository) belong to RoboShop AI or the shared platform.
Only touch them where a phase explicitly requires it (an Argo `Application` in
`argocd/`, a workflow in `.github/workflows/`, a Dependabot entry) and call it out
in the phase report. `/argocd`, `/grafana` and other path routes on jithendar.com
are owned by other workloads — the site must not shadow them.

## A3. Non-negotiable rules

**Safety of existing work**
1. Inspect before modifying. Read the relevant files before proposing a change to them.
2. Preserve working functionality, content, manifests, and infrastructure. Never delete content or workloads without explicit approval.
3. Do not touch live DNS, Cloudflare settings, production clusters, or shared Minikube workloads (e.g. RoboShop AI). Produce manifests, scripts, and runbooks; a human applies them.
4. Do not rebuild or re-platform the app. Prefer incremental changes. No new microservices unless justified in writing.
5. **Never expose a workload publicly before it is initialized and verified.** Ingress for any app with a first-run/setup flow must be gated (the WordPress hijack of 2026-10-27 happened because Argo forced ingress on before bootstrap ran).

**Honesty**
6. Never fabricate secrets, credentials, service IDs, test results, metrics, ratings, testimonials, client logos, author credentials, dates, quotes, benchmarks, or source URLs.
7. Only report a test/build/lint as passing if you actually ran it in this session and saw the output. Otherwise say "not run" and why.
8. If an external credential or service is missing, implement the integration behind configuration, add it to `.env.example` and the docs, and mark it **"Requires manual configuration"**. Do not simulate success.
9. Never claim Google News inclusion, ranking outcomes, or Search Console data. Google News discovery is automatic; do not build a Publisher Center submission flow.

**Editorial control**
10. AI never publishes, approves, or merges its own content. All AI output lands as a draft in a pull request requiring human review. The one exception is the editorial calendar under the publishing policy "Fully automated publishing", which an administrator must choose explicitly in Editorial calendar → Settings (Content settings → Publishing & scheduling). It can be paused at any time, and posts are checked again before they go out (D-148). Even then a calendar post is published only when all seven publication requirements hold (validated topic, complete article, checks, visual audits, a person's approval of the post exactly as it is unless the owner switched "Require a person's approval to publish" off, a confirmed and due schedule, no other publication), checked again at every step of `publish_flow`'s calendar mode; only an admin signed in as themselves can approve, never the automation, a flow or an API key (D-181).
11. Do not bypass, disable, or weaken security checks, branch protection, or tests to get green builds.

**Engineering hygiene**
12. Small, logically scoped changes described with Conventional Commit messages (`feat(seo): ...`). **Agents do not commit or push — leave changes uncommitted for the owner.**
13. No secrets in Git, logs, error responses, or client bundles. Server-only env vars must never be prefixed `NEXT_PUBLIC_`.
14. Pin third-party GitHub Actions to full commit SHAs with a version comment (new workflows; existing repo workflows use tags — see AUD-012).
15. Prefer existing dependencies; justify every new one in the phase report.
16. **Keep the user guide current.** Adding, changing or removing an admin page, a setting, an option or a feature
    also updates the in-app user guide in the same change: `src/lib/user-guide.ts` (guides and FAQ, in plain words),
    `src/lib/user-guide-settings.ts` (hand-written setting rows; the SEO agent, runtime settings and MCP scopes are
    generated from code) and, when a flow changes, its diagram in `docs/guide/diagrams/` (re-export with
    `scripts/export-guide-diagrams.sh`). `tests/user-guide.test.ts` fails when a nav page, form label, setting or
    diagram is not covered. See `docs/USER_GUIDE.md`.

## A4. Definition of done (every phase)

- [ ] `lint`, `typecheck`, `test`, and `build` have been run and their real output is summarized.
- [ ] New behavior has automated tests (or a documented reason why not).
- [ ] Relevant docs in `docs/` are updated, and the in-app user guide (rule 16).
- [ ] A new progress entry in `docs/progress/` (one file, see `docs/progress/README.md`; never edit `docs/PROGRESS.md`): what changed, files touched, commands run + results, open issues, manual steps required.
- [ ] Work stops and a phase report (A5) is produced. Do not start the next phase unprompted.

## A5. Phase report format

```
## Phase N report
### Summary (≤5 bullets)
### Changes (file → purpose)
### Commands run → result (pass / fail / not run + reason)
### Decisions made + rationale
### Blockers / needs human input
### Manual configuration required
### Recommended next step
```

## A6. When to stop and ask

- The repo contradicts this file in a way that changes architecture.
- A change would affect shared cluster resources, DNS, TLS, or existing URLs.
- An action is irreversible (data migration, deletion, redirects that drop URLs).
- Two reasonable approaches have materially different cost or risk.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
