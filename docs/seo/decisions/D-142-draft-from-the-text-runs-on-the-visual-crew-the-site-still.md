## D-142 "Draft from the text" runs on the Visual crew; the site still draws the infographic (2026-12-03)

- **Why.** 2026-12-03 the owner's draft for the Contabo k3s article failed with a bare "Request failed (502)": the web
  app's single call (Sonnet through LiteLLM) used exactly its 1,200 output tokens, the JSON was cut off, nothing parsed,
  and the route answered 502 (`seo_llm_usage` row: 3,361 in, 1,200 out, outcome `invalid`). The owner asked for the
  draft to use the crew image generator instead, so it is a run like every generated image, in the CrewAI console.
- **What.** With the SEO agent, a draft is a `media_generation_job` of kind `infographic` (migration
  `0066_media_job_infographic.sql`), run by **image_generation_flow** (prepare → draft → store). The Visual crew's new
  **Infographic writing agent** (task `infographic`, 4,000 output tokens) drafts the words from the article's current
  text (saved or not, sent with the job) around the focus. The layouts, item fields and length limits come from the
  web app with the job (`INFOGRAPHIC_RULES`), so the crew writes for what the site can draw. On completion the web app
  applies the same check as before (`checkDraft`: normalise, keep the chosen layout, drop items whose figures the
  article does not contain) and keeps the draft on the job (`brief`); the dialog follows the job and shows it.
- **Still never an image model.** The crew drafts words only: an infographic job is refused by the generate callback,
  and the site draws the picture (D-141). Nothing reaches the media library until the author saves.
- **Without the agent** the web app's own call drafts it (D-141), now with 4,000 output tokens; a draft with no usable
  words answers 422 with its message (and says when the answer was cut off), not a 502.
- **Where it shows.** AI & SEO → Runs (Image generation flow), the job's progress in the dialog (with Cancel). Drafts
  are not in Media → Generate's history (they are the editor's, and drawn nowhere). Switching the Image generation flow
  off fails the draft and says so; Start blank always works. The crew's model is the Visual crew's (the agent's
  default alias unless the console sets one for the Infographic writing agent); its usage is the agent's.
