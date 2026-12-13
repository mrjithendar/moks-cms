## D-244 More lab tools through Python sets, npm locks and the cache; only with a published checksum (KAN-93, 2026-12-14)

- **Why.** The lab plan's Groups B, D and E (cloud CLIs, IaC/deploy CLIs, AI CLIs) and the KAN-96 emulators had no
  clients in the lab. The image is near its 2500 MB limit, so nothing new goes in the image: every tool comes from the
  tool cache or a KAN-94 mirror (D-235), and only with a checksum or hash the project itself publishes.
- **Python sets with commands.** `lab/python-sets.toml` sets gain `commands`: running one of them installs the set
  (`pip --require-hashes`, `uv pip compile --generate-hashes` locks in `lab/sets/`) and puts `<set>/bin` on PATH.
  New sets: `aws` (AWS CLI v1, `aws`), `sam`, `azure` (`az`), `oci`, `linode` (`linode-cli`), `precommit`, `llm`,
  `hf` (`hf`, `huggingface-cli`), `aider`; `devops` gains `ansible-lint` and lists the `ansible*` commands. The
  existing `cloud` set already has boto3, google-cloud-storage and azure-storage-blob for the emulators.
- **npm tools.** `lab/npm/<tool>/package.json` + `package-lock.json` (every package with its sha512 `integrity`;
  `inBundle` entries are covered by their parent's). Running a listed command (`lab/npm/npm-tools.toml`) runs
  `npm ci --ignore-scripts` through the cache's npm mirror into the run's scratch folder: cdk, wrangler, vercel,
  netlify, heroku, neonctl, gemini, codex, mcp-inspector (wants Node 22.23.4+; the lab has 22.22.1, npm only warns).
- **Cache tools** (`app/data/lab_tools.toml`): k3d, supabase, rpk (Redpanda/Kafka emulator client) now publish
  sha256 files; pulumi as a folder runtime (D-234 `bin`).
- **Still out, and why.** No published sha256: age (proofs only), direnv, kube-linter (sigstore only), mongosh (`.sig`
  only), railway, websocat, copilot (md5 + asc). AWS CLI v2: PGP signature only (v1 from PyPI instead). gcloud/gsutil/bq:
  Google publishes sha256 only for the unversioned "latest" archives; the versioned 595.0.0 archives do not match
  them, so there is nothing stable to pin. psql and valkey-cli: no apt mirror (non-root, read-only root filesystem)
  and no Homebrew in the lab (D-235); Valkey publishes no release binaries. uv was already added (D-234).
- **Owner setting.** The sets and npm tools work only when `pypi` and `npm` are named in `LAB_TOOL_CACHE_MIRRORS`
  on the cache Deployment (empty = off, D-235). Not changed here.
