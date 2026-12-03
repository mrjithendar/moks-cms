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
5. Set budgets in LiteLLM. moks-cms has no budget of its own; its limits are counts (Settings → AI & models →
   Generation limits).

Settings → AI & models → Image & video generation shows what each alias resolves to and what it offers, and says what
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
author wrote. In the post and page editors: 📊 in the toolbar or Insert → *Infographic* (inline; portrait by default),
and *Make an infographic cover* under Featured image (landscape).

1. Choose a layout (key numbers, process or steps, comparison, timeline, checklist or takeaways, or "Choose for me"),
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

Limits: 20 drafts per author per 10 minutes, 60 previews per 5 minutes. Only Latin text renders offline (other scripts
and emoji make next/og fetch a font).

## Storage

Results wait under `jithendar/www/tmp/generated/` (private) and kept ones are copied to
`jithendar/www/media/{images|videos}/…`, with title, alt, caption, description and tags on the media row. Responsive
variants are made by `next/image` when served; nothing derived is stored. The prompt, parameters, reviewer's verdict
and job are kept per result (`image_generation`, `media_generation_job`) and shown in the library's attachment details
and in Media → Generate → History.

## Limits and usage

Settings → AI & models → Generation limits (env `MEDIA_*`): images and videos per author per hour and per day for the
site, jobs at once per author and (optionally) for the site, attempts, timeouts. Per job the CMS records backend
requests, files, sizes, duration, attempts, and LiteLLM's reported cost when it reports one (image calls usually do;
video often does not). Budgets in money are LiteLLM's.

## Where the code is

| Concern | Where |
|---|---|
| LiteLLM media client | `src/lib/media-gen/litellm.ts` |
| Options from LiteLLM, limits, presets | `src/lib/media-gen/capabilities.ts`, `catalog.ts` |
| Generation service (call, validate, store, keep) | `src/lib/media-gen/service.ts` |
| Jobs, watchdog, history, featured image | `src/lib/media-gen/jobs.ts`, `direct.ts`, `usage.ts` |
| Agent callbacks | `src/lib/media-gen/callbacks.ts` (routes in `src/lib/seo-agent/internal-server.ts`) |
| Admin API | `src/app/api/admin/media-gen/…` |
| UI | `src/app/admin/media/generate/`, `src/components/admin/media-gen/`, `GenerateImageDialog.tsx`, `GenerateVideoDialog.tsx`, Settings section `media-generation` |
| Crew and flows | `seo-agent/app/crews/visual.py`, `seo-agent/app/flows/media.py` |
| Schema | migration `0047_media_generation_jobs.sql` |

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
