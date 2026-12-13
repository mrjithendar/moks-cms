## D-112 Image and video generation: background jobs, the Visual crew, LiteLLM only (owner brief 2026-11-29)

Completes D-110: images and video were the last calls moks-cms made to a provider itself.

- **What.** Requests are recorded and answered at once (202 with the job); the SEO agent's `image_generation_flow` /
  `video_generation_flow` run the new Visual crew (brief → prompt → generate → review → metadata) and the web app calls
  LiteLLM's `/images/generations`, `/images/edits`, `/videos`. The direct Gemini and Veo code, their settings, routes
  and dialogs, and the news desk's direct OpenAI image call are removed. Details: [MEDIA_GENERATION.md](../../MEDIA_GENERATION.md).
- **The web app calls the media API, not the agent.** It owns the files, the media library and the limits, so the agent
  never holds a storage or media key; the agent writes prompts and judges results with LiteLLM's text models.
- **Options are declared, not guessed.** Size and count always; quality, format, transparency, durations only when the
  alias's model info lists them (`media_controls`). A model name never decides what is offered.
- **Without the agent** the web app's job queue sends the person's words; no alt text is invented.
- **Kept results are saved to the media library when the job completes** (before: only on "Use as cover"). Rejected
  ones are dropped; the author deletes what they do not want.
- **Old data.** Migration 0047 adds `media_generation_job`, columns on `image_generation`, `media.tags`; moves the
  saved `GEMINI_*` limits to `MEDIA_*`; archives the Gemini integration's options to `llm_config_archive` and deletes its
  sealed key. Old `gemini`/`openai` news cover providers mean the LiteLLM image model.
- **Not done**: masked inpainting/outpainting; test replay for the Visual crew; live verification with real models
  (verified against LiteLLM 1.111 with a fake upstream).
