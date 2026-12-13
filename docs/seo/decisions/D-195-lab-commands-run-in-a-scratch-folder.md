## D-195 Lab commands run in their own scratch folder; a write the lab cannot make is not a fact-check error (2026-12-13, KAN-35)

- **Problem.** "Vendor-Neutral AI Coding Harness: How to Choose One" stopped at Validation failed with "The draft has
  1 fact-check error(s)". Research, drafting and images had all succeeded. The error was the lab's, not the article's:
  the marked block `mkdir -p skills/review-terraform-plan && cat > skills/.../SKILL.md …` failed with
  `mkdir: Read-only file system`. The lab runner started every sandbox command in the image's WORKDIR `/srv`, and the
  lab pod's root filesystem is read-only (only `/tmp`, an emptyDir, can be written). Every article snippet that creates
  a file with a relative path failed the same way, and lab_verify records any failed command as an error flag, which
  blocks validation (D-148/D-158).
- **Fixes.** (1) `app/lab_runner.py`: a sandbox command runs in a new empty folder under `/tmp` (its cwd), removed after
  the command, as a reader would run it in an empty folder. k3s-ro commands are unchanged. (2) `lab_verify`: a failed
  command whose stderr says "Read-only file system" (a write outside that folder, e.g. `/etc/...`) is a warning
  "Not verified: the command writes outside the lab's writable folder", like a missing tool or a timeout (D-158). Any
  other failure stays an error. (3) The writer's lab note says each tagged block runs on its own in a new empty folder,
  with relative paths, and nothing is kept between blocks.
- **Not changed.** The pod keeps `readOnlyRootFilesystem: true` and the 128 Mi `/tmp` emptyDir (jithendar.com deploy).
  No setting; no migration.
