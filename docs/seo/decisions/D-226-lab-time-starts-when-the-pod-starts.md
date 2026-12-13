## D-226 A lab command's time starts when its pod starts, not while the node pulls the lab image (KAN-92, 2026-12-13)

- **Why.** D-224 made the lab image 636 MB. The first lab run on each node after that release took 97 s just to pull
  it, and the lab manager's 45 s timeout (`SEO_LAB_JOB_TIMEOUT_SECONDS`) counted the pull: every first run on a node
  ended "ephemeral lab job timed out after 45s" before the command ran. Kubernetes finishes the pull after the Job is
  deleted, so the next run on that node works, but a draft's check should not depend on which node it lands on.
- **Decision.**
  - After creating the Job, `LabManager` reads the Job's pod (the agent may already read pods) until the `lab`
    container is running or has run, then starts the command's timeout. If the pods cannot be read, the timeout starts
    at once, as before.
  - New setting `SEO_LAB_START_TIMEOUT_SECONDS`: how long a lab pod may take to start. 0 or unset = the same as
    `SEO_LAB_JOB_TIMEOUT_SECONDS`. The Job's `activeDeadlineSeconds` adds it, so Kubernetes does not stop a pod still
    pulling; the command inside keeps its own time (`LAB_TIMEOUT_SECONDS`, unchanged). The flow's call to the lab
    waits for both.
  - A pod that does not start in time answers `not_started`, and the draft gets the warning "Not verified: the lab pod
    did not start in time (…)", told apart from a command that ran too long.
- **Not done.** Pulling a new lab image onto every node before the first run (a pre-pull after each lab release).
  With the default start time equal to the job timeout, a first pull longer than that still ends as `not_started`;
  the owner sets `SEO_LAB_START_TIMEOUT_SECONDS` to cover the image's pull time.
