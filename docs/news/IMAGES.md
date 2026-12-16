# Cover images

`seo-agent/app/news/images.py`, `desk.make_cover`. Every news article gets a cover unless its content flow turns images off.

## Providers

| Provider | Default | Cost | Status |
|---|---|---|---|
| `template` | **yes** | free | Generated with Pillow: category colour gradient, an abstract node-graph illustration seeded by the article, the category label, the headline and "jithendar.com · News". Always available; the fallback for everything else. **Verified locally.** |
| `litellm` | no | per image (`image_prices.litellm`; default estimate $0.04) | The site's image model behind LiteLLM (`moks-cms-image`), called by the web app (D-112). Stored `gemini` and `openai` providers mean this. **Mock-tested only.** |
| Local Stable Diffusion | not offered | — | On CPU-only Minikube one 1024² image takes minutes and several GiB of RAM; it would starve the cluster for a cover. |

Prices are configuration, not facts: check the provider's current price list and set Settings → image prices; the
budget uses them for its checks. The image budget (per content flow and global, per day and month) is checked before generating.

## Pipeline

1. **Brief**: the Art director writes subject/composition/style/avoid from the image profile and the article.
2. **Prompt**: profile style prompt + brief; the negative prompt **always** includes people, faces, hands, logos,
   trademarks, brand names, copyrighted characters, text, letters, watermarks and UI screenshots.
3. **Variants**: up to N (profile, default 2).
4. **Safety check**: the vision model (a LiteLLM alias whose model reads images; Settings → vision model, empty:
   `cms-claude-sonnet-latest`) looks at each variant: faces, logos/trademarks, text artifacts, other issues,
   match to the brief. Unsafe variants are rejected and recorded (`news_images.status = rejected_safety`).
5. **Best**: the safe variant with the best brief match; if none is safe or the provider fails → the template cover.
6. **Optimise**: centre-crop to 1200×630 (OG/social) and 16:9 (1600×900 hero, 800 and 400 wide), WebP q82. Only pixels
   are copied: EXIF, ICC and text chunks from the provider are dropped.
7. **Metadata**: XMP `Iptc4xmpExt:DigitalSourceType` = `trainedAlgorithmicMedia` for AI images, `digitalCreation` for
   template covers; `news_images.ai_generated`; the media item's description says "AI-generated image (provider)" or
   "Generated template cover (not AI)".
8. **Store**: the existing media library (R2, `storeUpload`). Without media storage the draft still goes to review,
   flagged "no cover".
9. **Alt text**: a vision model looks at the **final** 1200×630 image (not the prompt) and writes 80–125 characters
   describing what is visible; outside that range the reviewer is warned. "Decorative" verdicts are recorded (N-14).

In review: pick an earlier stored cover and edit the alt text. **Regenerate** and **Use template cover** were removed in D-367: nothing wrote their result back to the news draft once the News Desk crew was gone (D-365).
Each regeneration is a `news_image_flow` run with its own cost.

## Safety rules (never depict)

Real people, faces, logos, trademarks, brand marks, copyrighted characters, readable text. Source images are never
used. A cover is an abstract illustration of the topic.
