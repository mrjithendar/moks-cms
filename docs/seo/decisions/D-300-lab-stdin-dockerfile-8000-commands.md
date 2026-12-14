## D-300 Lab docker shim reads a Dockerfile from stdin; lab commands up to 8,000 characters (2026-12-14)

- **Context.** The BuildKit draft's block `docker buildx build --platform linux/amd64,linux/arm64 … -f- . <<'EOF'` failed
  with exit 125, "lab: docker build option -f- is not supported in the lab": the D-279 shim only took `-f FILE`.
  Separately, a session's blocks (D-293) go to the lab as one command, and the 2,000-character limit was too small
  for a walkthrough of several blocks.
- **Decision: stdin Dockerfiles.** The shim (`seo-agent/app/execution/lab_build.py`) accepts `-f-`, `-f -`,
  `--file=-` and `docker build -` (stdin is the Dockerfile, no context). It writes stdin to
  `$TMPDIR/lab-dockerfile-*/Dockerfile` (the pod's /tmp emptyDir) and points buildctl's `dockerfile` local at it. Short
  options with the value attached (`-tname`, `-fpath`) are also accepted.
- **Decision: 8,000 characters (owner).** One constant on each side: `LAB_COMMAND_MAX` in
  `seo-agent/app/execution/evidence.py` (the `/internal/lab/run` request limit, recorded evidence, transcripts,
  re-verify) and `LAB_COMMAND_MAX` in `src/lib/editorial/lab-transcript.ts` (recordings and the re-verify callback).
- The shim lives in the lab image: it takes effect when the lab image is released.
