## D-258 Lab: the `cloud` Python set is split into one small set per cloud SDK (KAN-94, 2026-12-14)

- **Why.** A live sandbox run of `python3 -c "import boto3"` failed with "installing python set cloud took longer than
  180 s". The `cloud` set mapped boto3, the Google, Azure and OCI SDKs, hcloud, cloudflare and libcloud to one lock,
  so one import installed every cloud SDK. The tool cache served the files in about 34 s; the time went on pip
  writing thousands of files in the lab pod.
- **Change.** `seo-agent/lab/python-sets.toml` drops `[sets.cloud]` (and `lab/sets/cloud.in`/`cloud.txt`) for:
  - `boto3`: boto3, botocore. Kept apart from the `aws` set (AWS CLI v1), which pins its own dependencies.
  - `gcp`: google.cloud.storage, google.cloud.compute_v1 (`from google.cloud import storage` resolves here).
  - `azure-sdk`: azure.identity, azure.mgmt.compute, azure.storage.blob. The `azure` set stays the az CLI.
  - `oci`: the existing oci-cli set now also lists the `oci` module; oci-cli pins the same oci SDK, so no new lock.
  - `cloud-apis`: hcloud, cloudflare, libcloud.
  Each new lock is compiled like the others (`uv pip compile --universal --generate-hashes --only-binary :all:`, see
  `lab/sets/compile.sh`). The PyPI mirror's allowlist is built from every `lab/sets/*.txt`, and the writer note
  (D-248) reads the modules from the toml, so both follow without code changes.
- **Tests.** `test_lab_mirrors.py`: every module the `cloud` set listed maps to its new set, `cloud.txt` is gone, and
  the boto3 lock holds no Google package (and the other way round).
