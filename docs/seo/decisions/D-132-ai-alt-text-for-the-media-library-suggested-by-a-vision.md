## D-132 AI alt text for the media library: suggested by a vision model, saved only when a person accepts (plan P12, 2026-12-03)

- **First check.** Nothing in the media library (`src/app/admin/media/*`, `src/lib/media.ts`) wrote alt text with a
  model. Model-written alt text existed only for images the Visual crew generates (`seo-agent/app/flows/media.py`,
  written from the finished image) and for the news desk's covers (`seo-agent/app/news/desk.py`). An image uploaded to
  the library, or one with its alt text missing, had no AI help.
- **What.** Attachment details → Suggest alt text (staff), and for every public image missing alt text a bulk run
  (admins: it is many paid calls). A suggestion is stored as pending in `media_alt_suggestion` and shown for review;
  Accept writes it, as edited, through `updateMediaDetails` (title, caption, description and tags kept) and the audit
  log; Reject leaves the image alone. A bulk run (`media_alt_run`) never writes to images: its suggestions wait in
  Media → Alt text suggestions. Private images are not in bulk runs (one by one only).
- **Which model, and vision support.** The model is a LiteLLM alias like every other model call (no model is created or
  seeded): the runtime setting `MEDIA_ALT_TEXT_MODEL` (Settings → AI & models → AI alt text), empty meaning
  `LITELLM_MODEL`. Whether it reads images is what LiteLLM's `GET /model/info` says for that alias with this site's key
  (`supports_vision: true`), read with the same function image generation uses (`media-gen/litellm.ts aliasInfo`).
  Anything else (false, missing, not a chat model, alias not listed, LiteLLM unreachable) refuses with a message and
  sends nothing; vision is never inferred from a model name. An empty setting is not "off" because the model info is a
  reliable answer: a default alias that reads images works without configuration, one that does not says so.
- **Which client and budget.** A suggestion is a chat completion with an image, so it goes through the web app's one LLM
  client (`lib/llm/client.ts`, D-110) on `LITELLM_API_KEY`, not the media key: it is an LLM call and counts against the
  LLM budget. Before calling, the key's and team's budget is read from `/key/info` (`llmUsage`); used up = refused with
  the amounts. LiteLLM's own `budget_exceeded` refusal is reported the same way and stops a bulk run. Each call writes a
  `seo_llm_usage` row (purpose `media_alt_text`), a log line and the `seo_llm` metric; suggestions and runs keep cost.
- **Rules.** Only the image is sent (a 1024 px JPEG), never its file name, title or caption, which could carry a name.
  The answer is JSON `{alt, people_visible}`; post-processing removes labels, quotes and a leading "Image of" /
  "Picture of" / "Photo of" (kinds such as screenshot or diagram stay), capitalises, and cuts at 125 characters at a
  word. Names are forbidden in the prompt and flagged heuristically (a title such as "Dr.", or two capitalised words
  when people are visible); the reviewer is the guard, as a heuristic cannot be.
- **Technical constants** (not owner limits): 10 images per job batch, so other queued jobs run between batches; a run
  with no progress for 30 minutes is marked failed; a run stops after 3 images in a row without an answer; the Suggest
  button allows 30 suggestions per person per 10 minutes (an abuse guard); the copy sent is at most 1024 px.
