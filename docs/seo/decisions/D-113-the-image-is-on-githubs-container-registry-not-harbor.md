## D-113 The image is on GitHub's container registry, not Harbor (owner request 2026-11-29)

- **What.** The release pushes `ghcr.io/mrjithendar/moks-cms` (`:pr-<number>` and `:latest`) with the run's own
  `GITHUB_TOKEN`, as moks-rag does. Repository secrets `HARBOR_USERNAME` and `HARBOR_PASSWORD` are no longer read.
- **Why.** One less service to run: the self-hosted Harbor on mk4 is being removed.
- **Public.** Sites pull without a password. The release fails when the pushed image cannot be pulled that way (a new
  package can be private until someone changes its visibility once).
- **Not carried over:** releases already in Harbor. A rollback can only name a tag pushed after this change.
- **Release order:** release this, make the package public, then jithendar.com names the new image, then Harbor goes.
