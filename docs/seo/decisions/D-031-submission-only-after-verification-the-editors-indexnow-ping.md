## D-31 Submission only after verification; the editor's IndexNow ping only on visible changes
`updatePost` gained `notifySearchEngines: false` so an approved draft is submitted only after the live page passed
verification (the existing hook would otherwise ping IndexNow before the check). Independently, the existing
editor hook now skips saves that change no visible field, and goes through the batched submission log instead of one
job per URL. Legacy queued `indexnow` jobs still drain through the old handler.
