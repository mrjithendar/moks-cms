# Image and video generation (D-112)

Images and short videos are made as background jobs, by the SEO agent's **Visual crew**, through **LiteLLM**. The CMS
holds no image provider, model or provider key: it asks LiteLLM for an alias, and LiteLLM decides which provider and
model answer, holds their keys and enforces budgets (https://jithendar.com/llm/ui).

## Turning it on

1. **LiteLLM** (Admin UI → Models + Endpoints → Add Model), by hand, with these *Public Model Names*:
   - `moks-cms-image`: an image model (mode `image_generation`);
   - `moks-cms-video`: a video model (mode `video_generation`), only if you want video.
2. Allow the site's keys to use them: `jithendar-web` (the web app calls the media API) and its team
   `jithendar.com`. The crew's text and vision calls use `LITELLM_MODEL` (`cms-claude-sonnet-latest`) with the agent's key, which needs a model
   that can look at images (Claude Sonnet and similar can).
3. Optional, for controls beyond size and count, add `media_controls` to the alias's **Model Info** (below).
4. Optional: `LITELLM_MEDIA_API_KEY` in Secret `jithendar-com-env` gives images their own key, and so their own budget.
5. Set budgets in LiteLLM. moks-cms has no budget of its own; its limits are counts (Settings → Editorial calendar →
   Generation limits).

Editorial → Settings → Images & media → Image & video generation shows what each alias resolves to and what it offers, and says what
is missing.

### media_controls

Every LiteLLM image model takes a prompt, a count and a size, so those are always offered (default sizes 1024×1024,
1536×1024 and 1024×1536, which LiteLLM maps to each provider's aspect ratios). Anything provider-specific is not
guessed from a model's name; you declare it:

```json
{
  "media_controls": {
    "sizes": ["1024x1024", "1536x1024", "1024x1536"],
    "quality": ["low", "medium", "high"],
    "output_format": ["png", "webp", "jpeg"],
    "background": true,
    "max_n": 4,
    "edits": true
  }
}
```

| Key | Effect |
|---|---|
| `sizes` | the shapes offered |
| `quality`, `output_format` | shown only when listed; sent as those parameters |
| `background` | offers a transparent background (`background=transparent`) |
| `max_n` | images per request (default 4); more are asked in further requests |
| `edits` | reference images (variations, restyling, background replacement). Default: yes when LiteLLM lists `/v1/images/edits` for the model |
| `seconds` (video) | clip lengths offered |
| `reference` (video) | image-to-video. Default: yes when LiteLLM lists `image` among the model's input modalities |

Check each option once with your model: what LiteLLM passes on differs by provider. A slow model or several large
images may also need a longer "Image request timeout" (Generation limits; 90 s per request unless set).

## In the editor: featured image, article image, infographic (D-147)

The post and page editors offer exactly three things, each a background job, none with settings:

| | Where | What happens |
|---|---|---|
| **Featured image** | Featured image → **✨ Generate featured image** (one click) | one 16:9 image (Gemini 1K: 1376×768) from the title, summary, category and tags |
| **Article image** | toolbar **✨ AI image** (or `/` → Article image, or the image picker's Generate) → *Article image* | one 3:2 image (1264×848) of the selected text or the section at the cursor, with the title for context |
| **Infographic** | toolbar **✨ AI image** → *Infographic* | the dialog opens and drafts at once from the section (the Visual crew, a job of kind `infographic`); the author edits every word, previews and inserts; the site draws it |

The image prompts (`src/lib/media-gen/simple.ts`) are the ones the covers the owner liked came from (2026-11, D-146):
*"Editorial cover illustration for a technology article titled "…". <summary>. Topic: <category>, <tags>. Clean, modern,
professional style suitable for a blog header. No text, letters, logos or watermarks."*, and for an article image
*"Illustration for a section of a technology article titled "…". The section is about: <heading and paragraph, ≤ 500
characters>. Show this one idea as a single clear visual. …"*. Sent **as written**: no style preset, no prompt rewriting,
no review, one image. The run writes alt text, caption and tags from the finished image. Every other option stays in
**Media → Generate**; video is made there only.

**The status card** (`MediaJobCard`) shows the job type and its real stages (Queued → Preparing content → Generating
image → Validating result → Saving image → Completed; an infographic: Queued → Preparing content → Validating result →
Completed), when it started and for how long, and why it failed. Cancel while it runs; Try again after a failure. Done:
the image, its alt text (editable, required), **Use as cover** / **Insert image**, **Regenerate** (the same request as a
new job) or **Dismiss**. The author keeps writing meanwhile: the article image's card sits above the text.

**Where an article image or infographic goes.** When the author asks, the block at the cursor (its text) and its section
are remembered (`anchorAt`, `src/lib/media-gen/plan.ts`); when the result is approved, that block is found again by its
text, nearest its old position, and the image goes right after it; if it was rewritten, at the end of its section; if
the section is gone, at the end. The chooser says when the section already has an image.

**Approval.** Nothing in the post changes until the author approves and saves; an existing cover is replaced only by
**Use as cover**. Approving is recorded (audit `media.generate.used`, log `media_asset_approved`) through
`POST /api/admin/media-gen/outputs/{id}/used`.

**Job types.** Derived from the job, no column: `featured_image_generation` (an image job, purpose featured),
`article_image_generation` (any other image job), `infographic_generation` (kind infographic), `video_generation`
(Media → Generate). Every job view has `jobType` and `stage`. An infographic draft no longer holds an image
generation's place in the per-author concurrency limit (it is a text job).

## How a job runs

```
editor ✨ / Media → Generate ──POST /api/admin/media-gen/jobs──▶ web app: validate, record, return 202 {job}
                                                                   │ kickoff (crew) or job queue (direct)
                        SEO agent: image_generation_flow ◀─────────┘
  prepare → prompt (art director + prompt engineer) → generate ──callback──▶ web app ──▶ LiteLLM /images/generations
          → review (vision, through LiteLLM)  → metadata (vision) → store ──callback──▶ web app ──▶ R2 + media library
```

- **States**: pending → queued → running → reviewing → completed | failed | cancelled.
- **Video** (`video_generation_flow`): no review; the web app starts the clip, the flow polls it until done.
- **Without the SEO agent** (or "Let the Visual crew write the prompt" unticked with no agent): the web app's job queue
  generates from your words plus the preset's clauses. No text model is called, so no alt text is written for you.
- **Cancel** stops the job and the flow run; images that arrive afterwards are dropped.
- **Restarts**: every callback is a heartbeat. A job whose runner stops reporting (pod replaced) is started again, up
  to three times, and the replaced run is refused. A job no agent takes within 15 minutes fails with the reason.
- **Duplicates**: one active job per identical request; one active flow run per job.
- **Retries**: the reviewer accepting nothing can trigger another attempt (Generation limits → Attempts per image job,
  default 1). If it still accepts nothing, the closest *safe* image is kept with its notes. Unsafe images (real people,
  logos) are never kept. A temporary backend failure in the direct runner is retried, three requests in all.

## The Visual crew

AI & SEO → Crews → Visual crew: edit each agent's role, goal, backstory, model and task instructions like any crew.
AI & SEO → Flows → Image generation / Video generation: switch off, run by hand with parameters, schedule, or use as
a step in your own flow. (Test run/replay is not offered for this crew.)

| Agent | Does | When |
|---|---|---|
| Image brief agent | subject, audience, composition, constraints | skipped for a plain custom request with no article |
| Prompt engineering agent | the model prompt and what to avoid | always |
| Image quality review agent | looks at each image: accept, safe, score, issues | images, when "Check each image" is on |
| Image metadata agent | filename, title, alt text, caption, description, tags, **from the image** | images |

The reviewer and metadata agents are single vision calls (CrewAI's LLM adapter carries text only). Alt text is never
written from the prompt; for video it is left for the author.

## What you can ask for

Types: featured image, article illustration, technical architecture illustration, Kubernetes and cloud diagram, social
media graphic, LinkedIn image, blog thumbnail, profile or avatar, product image, infographic, video clip, custom.
14 style presets (editable, addable, can be switched off: Settings → Image & video generation). Composition, light,
camera, background, colours and "leave out" are worked into the prompt; LiteLLM's image API has no separate negative
prompt, so "leave out" is part of the prompt text.

Reference images use `/v1/images/edits`: say in the prompt whether you want a variation, a new background or a new
style. **Not offered**: masked inpainting and outpainting (no mask editor here).

Image models cannot write reliable text. Diagrams and the image model's "Infographic" purpose come out as shapes and
icons; for an infographic with exact words and numbers use **Infographics** (below), which the site draws itself.
**Explainer** is the default look for an article's cover (2026-12-01): written from the cover the owner liked best (image
generation #16), labelled left-to-right pipelines, a few people at screens, soft pastels, not crowded, no title text. The
dialog shows the cover's look selected, so it applies with "Improve my prompt with AI" off as well, and the prompt box then
holds the article's title, summary and `##` section headings. The reviewer checks an image made from a prompt as written
against that prompt only (not the purpose's rules), and in both modes turns down a crowded scene, a hard-to-read or
misspelled word, or the same title twice. A turned-down image is drawn again only when the owner's attempts setting
(MEDIA_IMAGE_MAX_ATTEMPTS) is above 1; one image per generation is the default.

The other look with words is **Labelled diagram**: the Visual crew reads
the article, plans 4–10 short labels copied from it (a label the article does not contain is dropped), writes each one in
quotes in the prompt, and the reviewer reads every word in the image: a missing, misspelled or extra word sends it back
for another attempt. For a reference diagram that must be exact, draw it in a diagram tool.

**Keeping the crew's prompts sensible** (visual-crew-v3, 2026-12-01; run #13 had asked for labels in an Editorial image
while its avoid list banned text, in 1,512 characters plus ~1,300 of avoid). Every look but Labelled diagram has no
words: its brief has no labels field, and both tasks are told so. The plan is one scene of at most 4 elements, showing
what the article describes, with at most one metaphor. In code, whatever the editable instructions say: a prompt over 900
characters, or one asking for text in a look without words, goes back to the prompt writer once (`crew.visual.tidy`)
and is cut at a sentence if the rewrite still fails; the crew's avoid list is kept to 6 items of at most 40 characters,
without "(e.g. …)" asides, because image models tend to draw what a prompt names. "Improve my prompt with AI" off skips
all of this and sends the person's words.

## Infographics (D-141)

Infographics are **drawn by the web app**, not by the image model, so every label and number is exactly what the
author wrote. In the post and page editors: 📊 in the toolbar or Insert → *Infographic* (inline; portrait by default).
(The Featured image panel's *Make an infographic cover* / *Use an infographic instead* was removed on 2026-12-04, D-146.)
Since D-147 the editor's entry is **✨ AI image → Infographic**, which opens the dialog and drafts at once.

1. Choose a layout (key numbers, process or steps, comparison, timeline, checklist or takeaways, architecture or flow,
   or "Choose for me"),
   a shape (16:9 1600×900, 4:5 1080×1350, 1:1 1080×1080) and light or dark colours.
2. **✨ Draft from the text** (the SEO agent, or LiteLLM): reads the article's current text (saved or not) and an
   optional focus (prefilled with the selected text or the current section). With the SEO agent (D-142) the **Visual
   crew's Infographic writing agent** drafts it as a run of **image_generation_flow** (a job of kind `infographic`; the
   dialog follows it and can cancel it; AI & SEO → Runs shows it); without the agent, one text-model call from the web
   app does. Either way the model may only use the article's facts; **an item with a figure the article does not
   contain is dropped** and listed, and figures in the title are flagged. Or **Start blank** (no AI needed).
3. Edit every field, **Preview** (drawn on the server, not stored), check the alt text (written from the items), then
   **Insert infographic** / **Use as cover**: the PNG goes to the media library with the alt text, the full text in its
   description and the tags `infographic` and the layout.

| Concern | Where |
|---|---|
| Spec, limits, figure check, alt text | `src/lib/infographics/spec.ts` (pure, client-safe) |
| Drawing (next/og: Satori + Resvg) | `src/lib/infographics/render.tsx` |
| AI draft on the Visual crew (job kind `infographic`, D-142) | `src/lib/infographics/jobs.ts`, `seo-agent/app/crews/visual.py` (`infographic`), `seo-agent/app/flows/media.py` |
| AI draft without the agent (`media_infographic` usage rows) | `src/lib/infographics/draft.ts` |
| Preview and keep | `src/lib/infographics/service.ts`, `src/app/api/admin/media-gen/infographics/` |
| Dialog | `src/components/admin/GenerateInfographicDialog.tsx` |

**Architecture or flow** (D-143) is the exact technical diagram: stages joined by arrows, left to right on a wide shape
and top to bottom on a tall one. Each stage has a name, up to four components (comma-separated, one box each) and an
optional note. A drafted diagram keeps only the components the article names (`checkNames`); the rest are listed as
left out. The spec is the editable source (Mermaid is not rendered: it needs a browser to lay out).

### Technical diagrams of calendar drafts as draw.io files (D-209)

A calendar draft's technical diagrams (Images in drafts → Infographics per draft) are **draw.io files** since D-209.
The job (kind `infographic`, `request.format = "drawio"`) asks the Visual crew's **diagram writer** (task `drawio`,
skill technical-diagram-review) for one mxfile from the section, in the subset the site draws
(`src/lib/diagrams/drawio.ts` `DRAWIO_RULES`). The web app checks it (`readDrawio`: structure, no DTD/entities/CDATA,
no scripts, links, URLs, images or custom properties, one page, size caps; `labelsNotInText`: every label word in the
article), keeps the canonical file (`writeDrawio`) on the job, and the draft's image settle stores it as a private
`.drawio` document next to the PNG drawn from it (`src/lib/diagrams/render.tsx`: the SVG layout without text as the
background, every label drawn by next/og in its bundled font). `diagram_source = {format: "drawio", drawio: {mediaId,
src, filename, bytes, sha256}, title, labels, cells}`. A refused file falls back to the infographic spec (the flow sends
`drawioRefused`; the row's note and a warning flag on the draft say why). The review page lists the diagrams with
Download .drawio, Open in diagrams.net (`#R` + the compressed file in the link) and Upload edited .drawio
(`POST /api/admin/editorial/diagrams/{id}`: checked, drawn again, swapped into the draft, alt text kept).

Limits: 20 drafts per author per 10 minutes, 60 previews per 5 minutes. Only Latin text renders offline (other scripts
and emoji make next/og fetch a font).

## Pages, news and labels (D-143)

- **Pages.** A job can be for a static page (`pageSlug`, column `media_generation_job.page_slug`): the crew then reads
  the page's title, description and text as the article, and History can be filtered by page. A job is for a post or a
  page, never both. The page editor sends it for saved pages.
- **News illustration** (purpose `news`): an editorial illustration (Editorial look) that must never pass for a
  photograph of a real event or person; the Photorealistic and Cinematic looks are refused for it (Media → Generate).
- **“AI-generated” label.** `media.ai_generated` is true for images and videos a model made (a kept generation, a news
  desk AI cover; migration 0067 filled it for existing rows). Readers see a small "AI-generated" label on such images in
  articles and pages (`ContentImage`) and on listing cards (`CoverImage`). Drawn infographics and uploads are never
  labelled. Editorial → Settings → Images & media → AI image labels (`MEDIA_AI_LABEL_OFF`) switches it off.

## Storage

Results wait under `jithendar/www/tmp/generated/` (private) and kept ones are copied to
`jithendar/www/media/{images|videos}/…`, with title, alt, caption, description and tags on the media row. Responsive
variants are made by `next/image` when served; nothing derived is stored. The prompt, parameters, reviewer's verdict
and job are kept per result (`image_generation`, `media_generation_job`) and shown in the library's attachment details
and in Media → Generate → History.

## Limits and usage

Editorial → Settings → Images & media → Generation limits (env `MEDIA_*`): images and videos per author per hour and per day for the
site, jobs at once per author and (optionally) for the site, attempts, timeouts. Per job the CMS records backend
requests, files, sizes, duration, attempts, and LiteLLM's reported cost when it reports one (image calls usually do;
video often does not). Budgets in money are LiteLLM's.

## Logs, metrics and traces (D-147)

**Logs.** Every job event is one JSON line from the web app with `event` and the job's fields (`jobId`, `jobType`,
`flow`, `runId`, `articleId`, `userId`, `modelAlias`, `resolvedModel`, `status`, `retryCount`, `errorCode`, `durationMs`):
`media_job_submitted`, `media_job_queued`, `media_job_started`, `media_litellm_request`, `media_image_generated`,
`media_job_retried`, `media_asset_stored`, `media_asset_approved`, `media_job_completed`, `media_job_failed`,
`media_job_cancelled`; the flow-run pod logs its steps (`flow_step`, `media_job`, `media_generated`, `media_stored`) with
the run id. Never a prompt, article text or key. In Loki only the collector's allow-listed fields remain
(docs/OBSERVABILITY.md); the whole line is in `kubectl logs`.

**Metrics** (web app, `/metrics`, job `jithendar-com`). Labels are bounded: `job_type`, `status`, `model_alias`,
`endpoint`, `error_category`, `reason`.

| Metric | Type |
|---|---|
| `moks_media_jobs_total{job_type}`, `…_jobs_completed_total{job_type}`, `…_jobs_failed_total{job_type, error_category}`, `…_jobs_cancelled_total{job_type}` | counters |
| `moks_media_job_duration_seconds{job_type, status}` (request → end), `moks_media_queue_wait_seconds{job_type}` (request → runner start) | histograms |
| `moks_media_litellm_requests_total{model_alias, endpoint, status}`, `moks_media_litellm_errors_total{model_alias, endpoint, error_category}` | counters |
| `moks_media_generation_duration_seconds{model_alias, endpoint}` (LiteLLM's answer) | histogram |
| `moks_media_generation_retries_total{job_type, reason}` (restart: a new runner; attempt: generated again) | counter |
| `moks_media_assets_stored_total{job_type}` | counter |
| `moks_media_infographic_render_duration_seconds{shape, outcome}` | histogram |
| `moks_media_jobs_active{job_type}`, `moks_media_oldest_active_job_seconds{job_type}`, `moks_media_worker_pods_active{flow, status}`, `moks_media_ai_generated_files`, `moks_media_ai_generated_bytes` | gauges from the database |

**Traces.** One trace per job: the request (`media.job.create`) → the kickoff (traceparent) → the run's root span
`flow.image_generation_flow` in its own pod (the agent stores the kickoff's traceparent in the run's `definition` and
continues it) → its steps and model calls → each callback to the web app (`seo-agent.callback`, with the LiteLLM call
and `media.store` with the R2 calls under it).

**Dashboard and alerts.** Grafana *Jithendar.com / MOKS-CMS – AI Media Generation* (mrjithendar/monitoring
`dashboards/private/Jithendar.com/jithendar-com-ai-media.json`), filters job type, model alias and status. Alerts in
k8s-deployments (`alerts.yml` group `moks-cms-media`): MoksMediaHighFailureRate, MoksMediaQueueBacklog,
MoksMediaWorkerPodFailures, MoksMediaLiteLLMErrors, MoksMediaLongRunningJob.

## Review 2026-12-03 (D-143)

An owner brief asked for a complete image generation platform through LiteLLM. What already met it: LiteLLM as the only
gateway with the alias's mode checked and no provider key in the CMS (D-110/D-112); background jobs on the Visual crew,
one pod per run on the Ubuntu 26.04 crews image (D-114/D-117), with cancel, dedupe, limits, restarts and attempts;
review and alt text from the image; R2 storage with usage tracking, AVIF/WebP variants when served and expiring
temporary results; covers and inline images in the post, page and news editors; drawn infographics (D-141/D-142);
audit logging. What D-143 added is listed above. Known limits: no SVG export (Mermaid source for diagrams since D-348); generation of several
suggestions at once is not offered (one image at a time); the news desk's legacy cover path
(`/news/images/generate`, used only by the retired per-story news flows' desk code) still calls LiteLLM directly.

## Content-aware visuals (D-348)

Phase 09 builds on the draft image pipeline above; the full record is
[D-348](seo/decisions/D-348-content-aware-visuals.md).

- **Where a visual goes.** `src/lib/editorial/visual-need.ts` decides per section, deterministically: a diagram where
  the section names system parts, figures, dates or ordered steps; an illustration where 80+ words explain a
  mechanism; nothing for the introduction, framing sections or opinion. The owner's counts are the maximum. The reason
  is kept on the draft image row and shown on the review page.
- **No invented evidence.** `src/lib/media-gen/evidence.ts` refuses a prompt that asks a model for screenshots,
  terminal or console output, logs, dashboards or metric charts (use the Lab), including a terminal, prompt or monitor
  shown next to commands, logs or metrics and whatever style word comes with it ("stylized" does not exempt it; only
  an icon or motif with no output in it passes), adds the same rule to the site's own
  article-image prompt, and flags an AI image described as a screenshot. It also catches other wordings (screengrab,
  print screen, a written-out command such as `kubectl get pods`, a line chart of latency) and the same requests in
  Spanish, Portuguese, French, German, Italian, Polish, Russian, Hindi, Chinese, Japanese and Korean. Text that looks
  like the site's cover template is checked like any other prompt.
- **No invented verification artefacts (KAN-179, D-381).** The same check refuses CI, build and coverage badges
  (shields.io style, status pills), test counts ("all 42 tests pass", "128 passed, 0 failed", "41 of 42 tests"),
  coverage figures, a build or checks state shown on a page, benchmark and Lighthouse figures, uptime or latency
  figures on a status page or panel, and verification reports; a style word never lets one through, while a
  "developer celebrating a passing build" or a CI pipeline flow diagram still passes. Each refusal names its rule
  (`fakeEvidence`), counts it in `moks_media_fake_evidence_refusals_total{rule,source}` and logs at most 200
  characters of the prompt. Prompts the server builds itself (`JobDeps.sitePrompt`) are no longer skipped: their
  article words (title, summary, topics, section, without the template's fixed sentences, `siteTemplateWords`) are
  checked for artefacts and for a screenshot of output, so a title edited to "Screenshot of output: all 42 tests
  pass" is refused while an article about `kubectl logs` keeps its section image. The draft image planner skips a
  refused request (status failed, note "Skipped: …", `generation.evidenceRefused`), and a retry after the title is
  fixed requests it. The agent applies the same rules (`seo-agent/app/fake_evidence.py`): a crew prompt that asks for
  evidence goes back to the prompt writer once, and is refused before the image call if the rewrite still asks;
  every prompt is checked again right before the image call
  (`seo_visual_fake_evidence_refusals_total{rule,source}`). Both sides run the shared cases in
  `tests/fixtures/fake-evidence.json`. A genuine figure comes from a real run: a Lab capture, a terminal capture or
  a link to the CI run. Rendering a badge as code from a verified CI record is not built (no CI-run record store
  exists).
- **Editable sources.** Diagrams keep the .drawio file (D-209) and now a Mermaid text written from the same checked
  diagram (`src/lib/diagrams/mermaid.ts`), copied from the review page.
- **No duplicates across articles.** `src/lib/media-gen/fingerprint.ts` (a 64-bit difference hash with sharp) and the
  media checksum; a matching illustration or diagram is not put in the draft (flag `visual_duplicate`).
- **Regenerate, history, stale jobs.** `regenerateDraftImage` (`POST /api/admin/editorial/images/{id}/regenerate`)
  starts one new job per image, keeps the earlier version in `generation.history`, and every write checks that the row
  still waits on that job. A person's change in the editor meanwhile is kept (`generation.personChose`).
- **Provenance, cost, duration.** `generation.provenance`, `costUsd`, `requests`, `attempts`, `durationMs` on every row.

## Where the code is

| Concern | Where |
|---|---|
| LiteLLM media client | `src/lib/media-gen/litellm.ts` |
| Options from LiteLLM, limits, presets | `src/lib/media-gen/capabilities.ts`, `catalog.ts` |
| Generation service (call, validate, store, keep) | `src/lib/media-gen/service.ts` |
| Jobs, watchdog, history, featured image | `src/lib/media-gen/jobs.ts`, `direct.ts`, `usage.ts` |
| Editor workflow (D-147) | `src/lib/media-gen/{simple,job-types,plan}.ts`, `src/components/admin/media-gen/MediaJobCard.tsx`, `CoverImagePicker.tsx`, `editor/BlockEditor.tsx` |
| AI labels (D-143) | `src/lib/media-gen/labels.ts`, `src/components/ContentImage.tsx`, `CoverImage.tsx`, `src/lib/content/db-source.ts` |
| Logs, metrics (D-147) | `src/lib/media-gen/job-log.ts`, `src/lib/metrics.ts` (`recordMedia*`, `mediaGauges`) |
| Agent callbacks | `src/lib/media-gen/callbacks.ts` (routes in `src/lib/seo-agent/internal-server.ts`) |
| Admin API | `src/app/api/admin/media-gen/…` |
| UI | `src/app/admin/media/generate/`, `src/components/admin/media-gen/`, Settings section `media-generation` |
| Crew and flows | `seo-agent/app/crews/visual.py`, `seo-agent/app/flows/media.py` |
| Schema | migrations `0047_media_generation_jobs.sql`, `0066_media_job_infographic.sql`, `0067_media_ai_generated.sql` |

## Troubleshooting

| Message | Cause |
|---|---|
| "LiteLLM has no model “moks-cms-image” for this site's key" | the alias is missing in LiteLLM, or the web key may not use it |
| "The LiteLLM model … is a chat model" | the alias's model mode is not image/video generation |
| Job failed `budget` | the key's or team's budget in LiteLLM is used up |
| Job failed `model` / `auth` | alias or key problem in LiteLLM |
| Job failed `flow_off` | the flow is switched off in AI & SEO → Flows |
| Job "Waiting for the SEO agent…" | the agent is down; it is retried for 15 minutes |
| "the reviewer could not check this image" | `LITELLM_MODEL` (`cms-claude-sonnet-latest`) points at a model that cannot see images |
