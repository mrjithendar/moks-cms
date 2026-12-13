## D-147 One click: featured image, article image, infographic; job types, stages, metrics and one trace per job (2026-12-04)

- **Why.** Owner brief "One-click AI image & infographic generation": exactly three generation types in the editor, each a
  CrewAI background job through LiteLLM's Gemini alias, a lightweight status with real stages, approval before anything
  changes, structured logs, `moks_media_*` metrics, one OpenTelemetry trace per job, a Grafana dashboard and alerts.
- **Editor.** Featured image: **✨ Generate featured image**, one click, no dialog: a job with D-146's prompt plus a topic
  line (category, up to three tags), 16:9. In the text: **✨ AI image** → *Article image* (one click, 3:2, the selection
  or the section at the cursor) or *Infographic* (the dialog opens and drafts at once; the author edits every word).
  `MediaJobCard` shows the stages, elapsed time and failure reason; Cancel, Try again, Regenerate, Dismiss; the image
  with its alt text and Use as cover / Insert image. Removed from the editor: the Generate image dialog, the video
  generation dialog, the separate ✨🖼 / 📊 / ✨🎬 buttons and D-143's 🧭 Plan images (its section analysis stays for the
  "this section already has an image" note). Video and every option stay in Media → Generate.
- **Placement.** The block at the cursor is remembered by its text and section (`anchorAt`); the approved image goes
  right after that block, found again nearest its old position, else at its section's end, else at the end.
- **Job types and stages** are derived, no migration: `featured_image_generation`, `article_image_generation`,
  `infographic_generation` (`video_generation` from Media → Generate); stages queued → preparing → generating →
  validating → storing → completed from the job's status and the flow's step. Every job view has `jobType` and `stage`.
  An infographic draft (a text job) no longer counts against the per-author image concurrency limit.
- **Logs.** One JSON line per lifecycle event with the job's fields (`jobLog`); approval is recorded through
  `POST /api/admin/media-gen/outputs/{id}/used` (audit `media.generate.used`). No prompt or article text in a log line.
- **Metrics.** D-143's `jithendar_media_*` became the brief's `moks_media_*` set (counters and histograms per pod, gauges
  from the database, plus `moks_media_oldest_active_job_seconds` for the long-running alert). Bounded labels only.
- **Traces.** The agent client sends `traceparent` on every call; the agent keeps a kickoff's traceparent in the run's
  `definition` and the run's root span continues it in its own pod. The web app also propagates context to
  `SEO_AGENT_URL` and `LITELLM_BASE_URL` (cluster services only).
- **Elsewhere.** Dashboard *MOKS-CMS – AI Media Generation* (mrjithendar/monitoring `jithendar-com-ai-media`); alerts
  group `moks-cms-media` (k8s-deployments): failure rate, queue backlog, worker pod failures, LiteLLM errors, long jobs.
- **Not done.** SVG export (next/og draws PNG only); a job-type column (derived instead); per-job worker health checks
  (the flow-run pod is a Kubernetes Job with the template's limits and deadline, D-114).
