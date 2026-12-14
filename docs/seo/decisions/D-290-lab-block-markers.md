## D-290 Lab block markers, expected output, hidden setup/teardown and a negative control (KAN-125, 2026-12-14)

- **Why.** Epic KAN-124 (comparison with Doc Detective, Runme, rustdoc/doctest, Instruqt…): a lab block passed when it
  exited 0. The article could not say a block should fail, should only be syntax-checked, needs an environment, or
  what it prints, and could not set up state the reader never sees.
- **Markers** (fence attributes on a `verify` block; `app/execution/lab_markers.py`): `lab="skip|ignore|no_run|should_fail"`,
  `exit="0,2"`, `env="K=v …"`, `cwd="rel/dir"`, `timeout="N"`. A block timeout only lowers
  `SEO_LAB_JOB_TIMEOUT_SECONDS`, never raises it (a larger value is a warning). `no_run`: bash -n, Python compile,
  terraform fmt -check (+ validate when init needs no download), JSON/YAML parse, node --check, gofmt -e.
- **Expected output.** The fence right after a block with `expect="exact|ellipsis|regex"`, compared with stdout.
  Similarity: setting `SEO_LAB_EXPECT_SIMILARITY`, **no default** (owner: no preset values); unset = exact, ellipsis
  and regex only. A checked expected-output block is not "Unrecorded output" (D-202): the evidence entry keeps
  `expected_output`.
- **Hidden blocks.** `lab="setup"` / `lab="teardown"` run around every sandbox block; `lab="check"` is a negative control
  run once with all sandbox steps (must fail before, pass after). Readers never see them: `strip_verify_fence_attrs`
  removes them and regex expectations from the saved body, and the site renderer and the preview drop them too
  (`src/lib/mdx/lab-blocks.ts`), for a Git article whose body the lab could not rewrite.
- **How it runs.** The verifier builds a bash script from the block (heredoc, subshell, `env`, `timeout -k 5`); the
  lab runner and its safety rules are unchanged. Such a block gets no terminal capture.
- **Flags.** A mismatch, a similarity-only match, a skip, a syntax-only check, a failed setup, a block timeout and a
  control that passes before the steps are **warnings** (owner: fallbacks stay warnings). An unexpected exit code, a
  failed syntax check and a control that still fails after the steps are errors, like a failed command. Skipped and
  syntax-checked blocks are never counted as verified. The transcript (D-286) gets outcomes `skipped`,
  `syntax_checked`, `output_mismatch`.
- **Writer.** `lab_tag_note()` teaches the markers in one paragraph; authors' syntax: `docs/seo/LAB_BLOCK_MARKERS.md`.
- **Sessions (D-293).** A `# lab:session` block keeps `exit`, `should_fail` and `expect`; `skip` and `no_run` blocks
  are left out of the session run; `env`, `cwd` and `timeout` are reported and ignored; hidden setup/teardown do not
  wrap session blocks. The negative control runs all steps in one shell, so exports and `cd` carry over there too.
