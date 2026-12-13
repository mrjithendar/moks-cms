## D-146 The editor's Generate is one prompt box: the title and summary as written, one 16:9 image (2026-12-04)

- **Why.** Owner 2026-12-04: "not satisfied with images generated", "10 days back images were good", "I don't want a
  bunch of options", "remove the Use an infographic instead option". Checked in production: the November covers came
  from the same model (`gemini-3.1-flash-image`, 1K, the archived Gemini setting) with the pre-D-112 prompt (title,
  summary, "Clean, modern, professional style suitable for a blog header. No text, letters, logos or watermarks.") at
  16:9, 1376×768. Since 2026-12-01 (cms #248/#250) the prompt also held the `##` section headings and the Explainer look
  with labels: runs #59–#62 drew posters of the headings with misspelled words; the size was 1536x1024 → 3:2.
- **What.** The editors' Generate dialog (cover, inline, Plan images) has one prompt box and Generate, then alt text
  and Use as cover / Insert image. The request (`src/lib/media-gen/simple.ts`): prompt as written, purpose recorded, no
  preset, `enhance: false`, `review: false`, one image, the offered size nearest 16:9. The automatic cover of a handed-off
  calendar draft sends the same. Still a job of image_generation_flow through LiteLLM (pods, history, alt text from the
  image); D-112's options stay in Media → Generate.
- **Gemini sizes.** For an alias LiteLLM reports as a Gemini model, with no `media_controls.sizes`, the offered sizes
  are Gemini's 1K sizes that LiteLLM maps exactly (`1376x768` 16:9, `1024x1024`, `768x1376`, `1264x848`, `848x1264`),
  the rule LiteLLM itself uses (`is_gemini_image_model`). Other providers keep the generic three.
- **Removed.** *Make an infographic cover* / *Use an infographic instead* under Featured image. Infographics stay in the
  toolbar (📊) and in Plan images.
