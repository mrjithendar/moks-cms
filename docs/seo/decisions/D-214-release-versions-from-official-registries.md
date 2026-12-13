## D-214 The researcher checks version numbers in the official registries (2026-12-13, KAN-48)

- **Problem.** The Terraform draft (draft 81277a3c, run 8c23b747) reached the editor with "The tutorial's lock file
  records AWS provider 6.69.1 … no official source or registry page confirmed that these provider versions exist"
  flagged as unsupported. The versions were real (6.69.1 was published 2026-10-15, Terraform 1.16.6 on 2026-10-14), but
  no tool could prove it: the Terraform Registry's pages are drawn by JavaScript (`fetch_allowlisted_docs` gets no text),
  release pages on GitHub are not official sources (D-191), and documentation pages rarely list versions. Every article
  that names a provider, CLI or package version would keep coming back with the same flag, and the gap check (D-205)
  could not clear it.
- **Decision.** A new researcher tool, `release_versions`, answered by the web app
  (`POST /editorial/research/release-versions`, `src/lib/editorial/release-versions.ts`) from each registry's own API:
  - `terraform-provider <namespace>/<type>`: `registry.terraform.io/v1/providers/…` (all versions, latest with its date;
    one version's date). A short version such as `6.70` lists the releases it covers (`covers`).
  - `hashicorp <product>` (terraform, vault, packer, …): `api.releases.hashicorp.com/v1/releases/…`; the latest is the
    newest non-pre-release.
  - `pypi <project>`: the project's release feed (`pypi.org/rss/project/…/releases.xml`: small, dated, newest first;
    no author address is kept) and `pypi.org/pypi/<project>/<version>/json` for one version. A pre-release is never
    "latest".
  - `npm <package>`: `registry.npmjs.org/<package>/latest` and `/<version>`; npm gives no dates there, and the answer
    says so.
  Only those four hosts are reachable (the guarded fetcher: https, DNS checked in the socket, redirects re-checked,
  2 MB). Names and versions are checked against each registry's pattern before any request. A registry 404 is an
  answer ("not in the registry" / `exists: false`), a timeout, 429 or 5xx is tried once more by the agent (as KAN-57
  does for documentation pages).
- **How it reaches the article.** The answer's `source_url` is the registry's human page for that version
  (`registry.terraform.io/providers/hashicorp/aws/6.69.1`, `releases.hashicorp.com/terraform/1.16.6/`,
  `pypi.org/project/…/<version>/`, `npmjs.com/package/…/v/<version>`). The tool reports it as read, so the researcher's
  postprocess keeps a fact that cites it; the brief stores it as an official source (not found through web search, so
  it counts towards the source minimum), and the writer may state the version. The researcher (agents-v4) is told to
  use it for any version number or release date, and the gap check's notes name it, so the writer's unsupported
  version claims are looked up before the draft is saved.
- **Not done.** GitHub releases stay out (D-191: not an official source). Helm charts, container images and Go modules
  are not covered; add an ecosystem here when an article needs one. Custom crews do not get the tool.
