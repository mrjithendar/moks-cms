## D-68 Image size gate against a committed baseline
`scripts/image-size.sh` reports uncompressed (`docker image inspect`) and compressed (`docker save | gzip`, close to the
registry's gzip layers) sizes in the job summary and fails above +15 % of `image-size-baseline.json`. The seo-agent gate
runs on the pull-request build (amd64); the web image is only built at release, so its gate runs there, before the
push. A baseline with null values reports and warns instead of failing, until it is filled from a CI run: this machine
has no container runtime, so no size was invented.
