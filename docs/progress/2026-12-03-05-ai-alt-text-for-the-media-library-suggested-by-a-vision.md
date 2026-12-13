## AI alt text for the media library: suggested by a vision model, saved only on Accept (2026-12-03, plan P12, D-132)

- **First check.** The media library could not write alt text with AI: nothing in `src/app/admin/media/*` or
  `src/lib/media.ts` called a model. Model-written alt text existed only for images the Visual crew generates
  (`seo-agent/app/flows/media.py`) and for news covers (`seo-agent/app/news/desk.py`). So it was built.
- **What changed.** (1) Attachment details → **✨ Suggest alt text** (staff): a vision model describes the image; the
  suggestion is shown under the Alt text field, editable, with what to check (people visible, may name a person,
  shortened), and is saved only with **Accept and save** (through `updateMediaDetails`: title, caption, description
  and tags kept; audited) or dropped with **Reject**. (2) The library page's **✨ Suggest alt text for N images**
  (admins): a background run in batches of 10 on the job queue (kind `media_alt_text`) with progress and Stop; its
  suggestions go to the new review queue **Media → Alt text suggestions** (`/admin/media/alt-text`), never straight to
  the images; public images only. (3) **Settings → AI & models → AI alt text**: the vision alias
  (`MEDIA_ALT_TEXT_MODEL`, empty = `LITELLM_MODEL`) and whether LiteLLM says it reads images. (4) Rules
  (`alt-text-rules.ts`): at most 125 characters cut at a word, no leading "Image of" / "Picture of" / "Photo of", no
  names (prompt + flags; the reviewer is the guard). (5) Only a 1024 px JPEG of the image is sent, never its file
  name, title or caption.
- **Vision and budget.** Used only when LiteLLM's `/model/info` says `supports_vision: true` for the alias (read with
  media-gen's `aliasInfo`); otherwise the message says so and nothing is sent. Calls go through `lib/llm/client.ts` on
  `LITELLM_API_KEY`: the key's and team's budget is checked first (`/key/info`) and LiteLLM's `budget_exceeded` is
  reported the same way (a bulk run stops). Each call writes a `seo_llm_usage` row (purpose `media_alt_text`), a log
  line and the `seo_llm` metric; suggestions and runs keep their cost.
- **Files.** `src/lib/media-gen/alt-text.ts`, `src/lib/media-gen/alt-text-rules.ts` (new);
  `src/app/admin/media/alt-text-actions.ts`, `AltTextSuggest.tsx`, `AltTextBulk.tsx`, `alt-text/page.tsx`,
  `alt-text/AltTextQueue.tsx` (new); `src/app/admin/media/MediaLibrary.tsx` (the button in Attachment details),
  `src/app/admin/media/page.tsx` (the bulk panel); `src/app/admin/settings/sections/media-alt-text.tsx` (new) and
  `index.ts`; `src/lib/runtime-settings.ts` (group `media-alt-text`), `src/lib/settings-areas.ts`,
  `src/lib/scheduler.ts` (job handler), `src/lib/user-guide.ts` (Media guide, FAQ); migration
  `0051_media_alt_text.sql` + rollback, `src/db/schema.ts` (`media_alt_suggestion`, `media_alt_run`); tests
  `tests/media-alt-text.test.ts`, `tests/media-alt-text-ui.test.tsx` (new), `tests/settings-area.test.tsx`. Docs:
  D-132, `docs/MEDIA.md` (AI alt text), `docs/LLM_GATEWAY.md`, `.env.example`.
- **Commands.** `npm run typecheck` passes; `npm run lint` 0 errors (the 6 warnings already on master, in
  `src/lib/reports/`); `vitest run --maxWorkers=3` 155 files (154 passed, 1 skipped), 1,709 tests (1,708 passed, 1
  skipped), the new `media-alt-text` files 33 tests. `npm run build` not run here (CI's image job builds it).
- **Manual steps.** None required. To use it: make sure the alias in Settings → AI & models → AI alt text (default
  `LITELLM_MODEL`) is a chat model whose model info in LiteLLM says `supports_vision: true` (the section shows it), and
  that `LITELLM_API_KEY` may use it. Not tried against a live LiteLLM or a real image model here.
- **Not done.** The review queue is not in the admin menu (it is linked from the library page whenever suggestions
  wait, and from the settings section), to keep the shared nav files untouched.
