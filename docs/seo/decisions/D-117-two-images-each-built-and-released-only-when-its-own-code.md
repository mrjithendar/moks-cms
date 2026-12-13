## D-117 Two images, each built and released only when its own code changed (owner request 2026-12-01)

- **What.** The owner: "make crew seperate docker image and deployment. it make build deply easy". The website image
  (`ghcr.io/mrjithendar/moks-cms`, root `Dockerfile`) is the web app only, on node:26-trixie-slim, without npm, npx or
  corepack. The crews image (`moks-cms-runner`, `seo-agent/Dockerfile`, D-114) is the only one with the agent: the
  agent service in either execution mode (`local` runs in that service, `kubernetes` in its run pods), the run pods and
  the dispatcher. This closes D-114's open point and replaces D-105's "one image". The website image was 488 MB
  compressed (amd64) with a copy of the agent that no site pod used.
- **Deployments** were already separate since D-114: a site's pages and worker run the website image; `seo-agent`, its
  run pods and the dispatcher CronJob run the crews image.
- **Build only what changed.** `scripts/changed-images.mjs` sorts paths into website, crews, both (ci-moks-cms.yml
  itself) or neither (docs, Markdown, the agent's tests and scripts). Pull requests build and smoke-test only what they
  change. A release builds an image when its files changed since the commit its published `:latest` was built from
  (`GIT_SHA`, read by `scripts/published-sha.sh`), not only in the merged pull request: a crews release that failed or
  was cancelled is then made up by the next merge instead of being skipped for good. An unknown commit builds the
  image. Manual runs: input `images` = changed / both / website / crews. `scope` keeps its `image` output (website or
  crews), which check, test, seo-agent and release read; publish moves `:latest` (and the crews' `sha-<commit>`) only for
  what was built.
- **Deploy only what changed.** The release summary names what to restart: everything, website or crews. A site's
  deploy takes it as input (jithendar.com `deploy-kubernetes.yml` `restart`, by image, website before crews: the web
  app applies the migrations the agent needs when it starts). Superseded by D-165: a release restarts everything.
- **Website and crews can now run different commits.** What they share (the callback API, the tables and migrations
  the web app owns) changes only in pull requests that touch both, and those release both. The contract tests run on
  every pull request. The crews' dispatcher CronJob pulls `:latest` on every tick, so a crews release reaches it
  before any deploy.
- **Rollback**: `pr-<n>` tags exist only for the image a pull request built: use the last tag that exists for that
  image.
- **Kept**: the name `moks-cms-runner` (a new name would need new manifests and a new public package).
