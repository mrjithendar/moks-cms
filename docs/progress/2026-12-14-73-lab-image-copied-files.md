## Lab image release covers every file it copies (2026-12-14)

- `scripts/changed-images.mjs` missed four files `seo-agent/Dockerfile.lab` copies (`lab_build.py`, `lab_session.py`,
  `lab_markers.py`, `lab_qemu.py`) and the apt/registry tool mirrors, so #515's docker shim fix (D-300) released no lab
  image. They are listed now, and `tests/changed-images.test.ts` reads every `COPY` of `Dockerfile.lab` and fails when
  one would not release the lab image.
