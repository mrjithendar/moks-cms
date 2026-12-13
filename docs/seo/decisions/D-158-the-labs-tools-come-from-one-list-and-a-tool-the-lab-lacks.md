## D-158 The lab's tools come from one list, and a tool the lab lacks is a warning (2026-12-04)

- **Why.** A Terraform calendar draft failed validation with "2 fact-check errors": `terraform version` and
  `terraform plan -help` exited 127, `terraform: command not found`. Both commands are right; the lab image had no
  terraform. The writer was told the sandbox runs "Linux/CLI tools like sshd, ssh-keygen, openssl, helm, bash", so it
  marked a tool the image did not have, and every non-zero exit counted as an error about the article.
- **Decision.**
  - **One list.** `seo-agent/app/data/lab_tools.toml` names every command-line tool in the lab: for each, the version,
    the download URL per architecture, the binary's path inside an archive and the sha256 of each download. Dockerfile.lab
    installs from it (`app/execution/lab_tools.py install`, standard library only) and refuses a download whose sha256
    does not match; kubectl and helm moved there (they were downloaded unchecked), terraform 1.17.3 and OpenTofu
    1.13.11 are new. CI's lab smoke test runs `lab_tools.py check`: every base command on PATH, every tool's check
    printing its listed version. The writer's instructions and the run log list exactly these commands.
  - **Adding a tool** is one table in the list and a merge: changed-images.mjs sends the list to the lab and crews
    images, CI releases the lab image, and lab Jobs pull the newest. The agent needs a `restart: crews` deploy for the
    writer to hear about it.
  - **A missing tool is a warning.** Exit 127 with bash's "X: command not found" gives the draft a warning ("Not
    verified: the lab has no X"), and the run log names the missing tools. So does a lab pod that never answers
    (LabManager's timeout, now marked `timed_out`), which can happen while a node pulls a new, larger lab image. Any
    other non-zero exit is still an error.
- **Not done.** No tool is installed when a command runs: the sandbox has no internet access on purpose, because the
  writer, a model, chooses its commands. No bot opens "add this tool" pull requests yet; the run log shows what is
  missing. No offline Terraform providers: `terraform init`, `validate` and `plan` still cannot run in the lab.
